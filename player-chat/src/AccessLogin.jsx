import { Button, Input } from 'antd'
import UIProvider from './UIProvider'

export default function AccessLogin({ login, password, setPassword, error, busy }) {
  return <UIProvider><main className="access-screen"><form className="access-card" onSubmit={login}>
    <h1>输入访问密码</h1>
    <p>请输入项目作者简历中手机号的后四位。</p>
    <Input.OTP length={4} type="text" size="large" aria-label="四位演示访问密码" value={password} onChange={setPassword} />
    {error && <p className="access-error" role="alert">{error}</p>}
    <Button type="primary" htmlType="submit" block loading={busy}>进入演示</Button>
    <small>验证后可浏览作品，并进入项目体验。</small>
  </form></main></UIProvider>
}
