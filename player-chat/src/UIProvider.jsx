import ConfigProvider from 'antd/es/config-provider'
import zhCN from 'antd/locale/zh_CN'

// Antd reads literal values, so these mirror styles/tokens.css (pale-blue ground, navy ink, one blue accent).
const FONT = "'Space Grotesk', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', system-ui, sans-serif"

const theme = {
  token: {
    colorPrimary: '#1d62bd',
    colorInfo: '#1d62bd',
    colorSuccess: '#23694a',
    colorWarning: '#8a5a0b',
    colorError: '#b0302a',
    colorText: '#283850',
    colorTextSecondary: '#4f5f76',
    colorTextTertiary: '#66758b',
    colorBorder: '#c9d3e1',
    colorBorderSecondary: '#dde4ee',
    colorBgLayout: '#e9f1fa',
    colorBgContainer: '#f9fbfe',
    colorBgElevated: '#f7fafd',
    colorFillAlter: '#eef3f9',
    borderRadius: 8,
    borderRadiusLG: 12,
    controlHeight: 36,
    fontFamily: FONT,
    fontSize: 14,
    motionDurationMid: '0.18s',
    boxShadowSecondary: '0 10px 30px rgb(18 48 92 / 14%), 0 2px 6px rgb(18 48 92 / 8%)',
  },
  components: {
    Table: { headerBg: '#eef3f9', headerColor: '#4f5f76', headerSplitColor: 'transparent', rowHoverBg: '#f1f6fc', borderColor: '#dde4ee', cellPaddingBlock: 12 },
    Drawer: { colorBgElevated: '#f7fafd' },
    Button: { primaryShadow: 'none', defaultShadow: 'none', dangerShadow: 'none', fontWeight: 500 },
    Input: { activeShadow: '0 0 0 3px rgb(29 98 189 / 18%)' },
    Select: { optionSelectedBg: '#e3edf9' },
    Pagination: { itemActiveBg: '#e3edf9' },
  },
}

export default function UIProvider({ children }) {
  return <ConfigProvider locale={zhCN} theme={theme}>{children}</ConfigProvider>
}
