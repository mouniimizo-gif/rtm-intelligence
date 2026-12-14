import type { AppModule } from '../lib/modules'

export function PlannedModulePage({ module }: { module: AppModule }) {
  const Icon = module.icon
  return (
    <section className="card planned">
      <div className="planned-icon" aria-hidden="true"><Icon size={28} strokeWidth={1.6} /></div>
      <h2>{module.label}</h2>
      <p className="muted">This module is planned and will be built in an upcoming step.</p>
      <ul className="planned-list">
        {module.plannedFeatures.map((f) => <li key={f}>{f}</li>)}
      </ul>
    </section>
  )
}
