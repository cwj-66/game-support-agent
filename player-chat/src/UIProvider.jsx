import { useSyncExternalStore } from 'react'
import ConfigProvider from 'antd/es/config-provider'
import zhCN from 'antd/locale/zh_CN'

// Antd reads literal values, so these mirror styles/tokens.css.
const FONT = "Inter, PingFang SC, Microsoft YaHei, sans-serif"

const theme = {
  token: {
    colorPrimary: '#3b5bdb',
    colorInfo: '#3b5bdb',
    colorSuccess: '#23694a',
    colorWarning: '#8a5a0b',
    colorError: '#b0302a',
    colorText: '#374151',
    colorTextSecondary: '#596577',
    colorTextTertiary: '#596577',
    colorTextPlaceholder: '#596577',
    colorBorder: '#c9d3e1',
    colorBorderSecondary: '#dde4ee',
    colorBgLayout: '#eef1f5',
    colorBgContainer: '#ffffff',
    colorBgElevated: '#ffffff',
    colorFillAlter: '#f7f8fa',
    borderRadius: 8,
    borderRadiusLG: 12,
    controlHeight: 36,
    fontFamily: FONT,
    fontSize: 14,
    motionDurationMid: '0.18s',
    boxShadowSecondary: '0 10px 30px rgb(18 48 92 / 14%), 0 2px 6px rgb(18 48 92 / 8%)',
  },
  components: {
    Table: { headerBg: '#f7f8fa', headerColor: '#596577', headerSplitColor: 'transparent', rowHoverBg: '#f7f8fa', borderColor: '#dde4ee', cellPaddingBlock: 12 },
    Drawer: { colorBgElevated: '#ffffff' },
    Button: { primaryShadow: 'none', defaultShadow: 'none', dangerShadow: 'none', fontWeight: 500 },
    Input: { activeShadow: '0 0 0 3px rgb(29 98 189 / 18%)' },
    Select: { optionSelectedBg: '#edf1fd' },
    Pagination: { itemActiveBg: '#edf1fd' },
  },
}

// CSS alone cancels animationend, leaving dropdowns stuck on their hidden first frame.
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
const staticTheme = { ...theme, token: { ...theme.token, motion: false } }
function subscribeMotion(onChange) {
  reduceMotion.addEventListener('change', onChange)
  return () => reduceMotion.removeEventListener('change', onChange)
}

export default function UIProvider({ children }) {
  const reduced = useSyncExternalStore(subscribeMotion, () => reduceMotion.matches)
  return <ConfigProvider locale={zhCN} theme={reduced ? staticTheme : theme}>{children}</ConfigProvider>
}
