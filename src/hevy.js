// Small Hevy API client. Base URL and shapes from developers.hevy.com/docs (read Dec 18, 2026).
//
// Safety rule: this module has no create or delete call, and it can only update a routine when
// the caller's write policy (policy.js) allows that routine.

const API = 'https://api.hevyapp.com';

export class HevyError extends Error {
  constructor(status, body, path) {
    super(`Hevy API ${path} answered ${status}: ${String(body).slice(0, 300)}`);
    this.status = status;
    this.body = body;
  }
}

export function makeClient(accessToken, fetchImpl = fetch) {
  async function call(method, path, json) {
    const res = await fetchImpl(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(json ? { 'Content-Type': 'application/json' } : {}),
      },
      body: json ? JSON.stringify(json) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new HevyError(res.status, text, path);
    return text ? JSON.parse(text) : null;
  }

  return {
    // scope: read-workout
    getWorkout: (workoutId) => call('GET', `/v1/workouts/${encodeURIComponent(workoutId)}`),

    // scope: read-workout. Returns the "exercise_history" array: one row per set, with
    // workout_id, workout_start_time, weight_kg, reps, rpe, set_type, ...
    async getExerciseHistory(templateId, { startDate, endDate } = {}) {
      const q = new URLSearchParams();
      if (startDate) q.set('start_date', startDate);
      if (endDate) q.set('end_date', endDate);
      const qs = q.toString() ? `?${q}` : '';
      const data = await call('GET', `/v1/exercise_history/${encodeURIComponent(templateId)}${qs}`);
      return data?.exercise_history ?? [];
    },

    // scope: read-routine (included in modify-routine). GET /v1/routines?page&pageSize, at most
    // 10 per page; answer { page, page_count, routines }. Stops after maxPages pages.
    async listRoutines({ maxPages = 10 } = {}) {
      const all = [];
      for (let page = 1; page <= maxPages; page++) {
        let data;
        try {
          data = await call('GET', `/v1/routines?page=${page}&pageSize=10`);
        } catch (err) {
          if (err.status === 404) break; // past the last page, or no routines at all
          throw err;
        }
        all.push(...(data?.routines ?? []));
        if (!data?.page_count || page >= data.page_count) break;
      }
      return all;
    },

    // scope: read-routine (included in modify-routine)
    async getRoutine(routineId) {
      const data = await call('GET', `/v1/routines/${encodeURIComponent(routineId)}`);
      return data?.routine ?? data;
    },

    // scope: modify-routine. Refuses unless the policy allows this routine.
    async updateRoutine(policy, routineId, routine) {
      if (!policy?.canWrite(routineId)) {
        throw new Error(`Refusing to update routine ${routineId}: ${policy ? policy.describe(routineId) : 'no write policy'}`);
      }
      const data = await call('PUT', `/v1/routines/${encodeURIComponent(routineId)}`, { routine });
      return data?.routine ?? data;
    },
  };
}
