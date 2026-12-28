import { NavLink } from 'react-router-dom'
import { Waypoints } from 'lucide-react'
import { MODULES, MODULE_GROUPS } from '../lib/modules'

export function Sidebar() {
  return (
    <aside className="sidebar" aria-label="Main navigation">
      <div className="brand">
        <div className="brand-mark" aria-hidden="true"><Waypoints size={20} strokeWidth={2.2} /></div>
        <div>
          <div className="brand-name">RTM Intelligence</div>
          <div className="brand-tag">Route to Market</div>
        </div>
      </div>
      <nav className="nav">
        {MODULE_GROUPS.map((group) => (
          <div key={group} className="nav-group">
            <div className="nav-group-label">{group}</div>
            {MODULES.filter((m) => m.group === group).map((m) => {
              const Icon = m.icon
              return (
                <NavLink key={m.id} to={m.path} className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
                  <Icon size={17} strokeWidth={1.8} aria-hidden="true" />
                  <span className="nav-label">{m.label}</span>
                  {m.status === 'planned' && <span className="nav-badge">Soon</span>}
                </NavLink>
              )
            })}
          </div>
        ))}
      </nav>
    </aside>
  )
}
