import { dollars, PAY_SOURCE, payOf, type RoleId, ROLES } from "./pay";
import { WORK } from "./work";

/** What the work pays and why, as a table on a drawing: a schedule. */
export default function PaySchedule() {
  const roles = [...new Set(WORK.map(({ role }) => role))];
  return (
    <section className="schedule" aria-labelledby="pay-title">
      <h2 id="pay-title">What the work pays</h2>
      <p>A plan that passes pays a month of a real starting salary: that of whoever does this work for a living.</p>
      <table>
        <thead>
          <tr>
            <th scope="col">You work as</th>
            <th scope="col">Starting salary</th>
            <th scope="col">A plan pays</th>
            <th scope="col">Plans</th>
          </tr>
        </thead>
        <tbody>
          {roles.map((id: RoleId) => (
            <tr key={id}>
              <th scope="row">{ROLES[id].name}</th>
              <td>
                <a href={ROLES[id].source}>{dollars(ROLES[id].starting)} a year</a>
              </td>
              <td>
                <strong>{dollars(payOf(id))}</strong>
              </td>
              <td>
                {WORK.filter(({ role }) => role === id)
                  .map(({ title }) => title)
                  .join(", ")}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted">
        U.S. Bureau of Labor Statistics, May 2025. It doesn't collect starting salaries as such, but tells newcomers to{" "}
        <a href={PAY_SOURCE}>expect pay near the 10th or 25th percentile</a>. These are the 10th: one in ten earns less.
      </p>
    </section>
  );
}
