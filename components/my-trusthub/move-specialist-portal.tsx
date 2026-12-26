import type { MovePortal } from "@/lib/my-trusthub/specialist-portal";

export function MoveSpecialistPortal({ portal }: { portal: MovePortal }) {
  return (
    <article className="myth-panel myth-span-three">
      <div className="myth-panel-heading">
        <h2>{portal.title}</h2>
        <a href={portal.workspaceHref}>Open My Move</a>
      </div>
      <p className="myth-muted">
        The Move specialist workspace is the existing My Move experience. Its design, tools, and saved research stay there.
      </p>
      <dl className="myth-stats">
        {portal.metrics.map((metric) => (
          <div key={metric.id}>
            <dt>{metric.label}</dt>
            <dd>{metric.status === "counted" ? metric.value : "Not counted"}</dd>
          </div>
        ))}
      </dl>
      {portal.metrics.map((metric) =>
        metric.status === "unavailable" ? (
          <p className="myth-muted" key={`${metric.id}-reason`}>{metric.reason}</p>
        ) : null,
      )}
      <p className="myth-muted">{portal.preservation}</p>
    </article>
  );
}
