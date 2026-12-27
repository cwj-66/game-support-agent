import Drawer from 'antd/es/drawer'

// Ant may focus the portal root while the drawer opens. Remember the real trigger
// and leave focus alone when the user already moved to another control.
export default function SupportDrawer({ returnFocus, afterOpenChange, ...props }) {
  return <Drawer {...props} focusable={{ focusTriggerAfterClose: false }}
    afterOpenChange={open => {
      const active = document.activeElement
      if (!open && !props.open && (active === document.body || active?.closest('.ant-drawer:not(.ant-drawer-open)'))) {
        returnFocus?.current?.focus({ preventScroll: true })
      }
      afterOpenChange?.(open)
    }} />
}
