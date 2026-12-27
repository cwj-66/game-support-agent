import Select from 'antd/es/select'
import {
  CheckOutlined, CheckCircleFilled, ClockCircleOutlined, ControlOutlined, DownOutlined,
  ExclamationCircleOutlined, PieChartOutlined, UnorderedListOutlined,
} from '@ant-design/icons'
import { STATUS_MAP, STATUS_OPTIONS } from '../ticketMeta'
import Glass from './Glass'
import '../styles/glass-select.css'

const statusIcons = {
  pending: ClockCircleOutlined,
  processing: PieChartOutlined,
  escalated: ExclamationCircleOutlined,
  resolved: CheckCircleFilled,
}

export function TicketStatus({ status }) {
  const Icon = statusIcons[status] || UnorderedListOutlined
  return <span className={`request-status state-${status || 'all'}`}>
    <Icon aria-hidden="true" />{STATUS_MAP[status]?.text || status || '全部状态'}
  </span>
}

export function StatusFilter({ value, onChange }) {
  return <GlassSelect className="tickets-filter" active={!!value} aria-label="按状态筛选"
    prefix={<ControlOutlined aria-hidden="true" />} placement="bottomRight"
    popupMatchSelectWidth={194} value={value} onChange={onChange} options={STATUS_OPTIONS}
    optionRender={({ value: status }) => <TicketStatus status={status} />} />
}

// Keep Ant's keyboard navigation, focus restoration and the listbox portal.
export default function GlassSelect({ className = '', active, ...props }) {
  return <div className={`glass-select ${className}`.trim()} data-active={active}>
    <Glass as="span" className="filter-lens" aria-hidden="true" glass={{ scale: 14, blur: 5, elasticity: 0 }} />
    <Select
      variant="borderless"
      virtual={false}
      suffixIcon={<DownOutlined aria-hidden="true" />}
      classNames={{ popup: { root: 'tickets-filter-popup' } }}
      menuItemSelectedIcon={<CheckOutlined aria-hidden="true" />}
      popupRender={menu => <div className="filter-popover">
        <Glass as="span" className="filter-lens" aria-hidden="true" glass={{ scale: 27, blur: 0, aberration: 1, elasticity: 0 }} />
        {menu}
      </div>}
      {...props}
    />
  </div>
}
