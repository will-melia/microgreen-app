import { createContext, useContext } from 'react'
import { NavLink } from 'react-router-dom'
import Icon from './art/icons.jsx'

export const Add = createContext(() => {})
/** const add = useAdd(); add('sow') | add('order', { customer_id }) | add('buy') | add() to choose. Works from any page. */
export const useAdd = () => useContext(Add)

const TABS = {
  '/trays': [['/trays', 'Growing', 'trays'], ['/trays/to-sow', 'To sow', 'sow'], ['/trays/seed', 'Seed', 'bag'], ['/trays/history', 'History', 'history']],
  '/orders': [['/orders', 'Week', 'calendar'], ['/orders/pack', 'Pack', 'box'], ['/orders/standing', 'Standing', 'repeat'], ['/orders/all', 'All', 'list']],
  '/customers': [['/customers', 'Customers', 'customers'], ['/customers/prospects', 'Prospects', 'phone']],
  '/crops': [['/crops', 'Crops', 'crops'], ['/crops/trials', 'Trials', 'beaker']],
  '/money': [['/money', 'Sales', 'chart'], ['/money/owed', 'Owed', 'paid'], ['/money/costs', 'Costs', 'tag']],
}
export function Tabs({ of }) {
  return <nav className="tabs noprint" aria-label="On this page">{TABS[of].map(([to, label, icon]) => <NavLink key={to} to={to} end className={({ isActive }) => (isActive ? 'on' : '')}><Icon name={icon} />{label}</NavLink>)}</nav>
}
