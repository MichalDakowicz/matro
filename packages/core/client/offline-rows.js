/**
 * Overlay live jobs without changing the order of the stored rows.
 * @template {{id: string}} Record
 * @template Job
 * @param {Record[]} records
 * @param {Job[]} jobs
 * @param {(job: Job) => string} jobId
 * @returns {{id: string, record?: Record, job?: Job}[]}
 */
export function offlineRows(records, jobs, jobId) {
  const active = new Map(jobs.map(job => [jobId(job), job]));
  const rows = records.map(record => {
    const { id } = record, job = active.get(id);
    active.delete(id);
    return { id, record, job };
  });
  return [...rows, ...Array.from(active, ([id, job]) => ({ id, job }))];
}
