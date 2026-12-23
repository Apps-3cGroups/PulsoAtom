import { useEffect, useRef, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { Alert, Button, Form, Input } from 'antd';
import { MailOutlined } from '@ant-design/icons';
import { api } from '../services/api';

export default function LoginForm({ onLogin }) {
  const [step, setStep] = useState('request');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [retryAt, setRetryAt] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [form] = Form.useForm();
  const codeInput = useRef(null);
  const verifying = step === 'verify';
  const password = step === 'password';

  useEffect(() => {
    if (!retryAt) return;
    const timer = setInterval(() => {
      const left = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
      setSeconds(left);
      if (!left) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [retryAt]);

  function switchStep(next) {
    setError(null);
    form.resetFields(['code', 'password']);
    setStep(next);
  }

  async function submit(action, values) {
    if (busy) return;
    setBusy(action);
    setError(null);
    try {
      if (action === 'request') {
        const address = values.email.trim().toLowerCase();
        await api('/auth/otp/request', { method: 'POST', body: { email: address } });
        setEmail(address);
        setSeconds(60);
        setRetryAt(Date.now() + 60_000);
        switchStep('verify');
        return;
      }
      const result = await api(action === 'password' ? '/auth/login' : '/auth/otp/verify', {
        method: 'POST', body: action === 'password' ? { email: values.email.trim(), password: values.password } : { email, code: values.code },
      });
      onLogin(result.user);
    } catch (caught) {
      setError(caught.message);
      if (action === 'verify') codeInput.current?.select();
    } finally { setBusy(null); }
  }

  return <>
    <h2>{verifying ? 'Revisa tu correo' : 'Inicia sesión'}</h2>
    {verifying ? <p role="status">Si <strong>{email}</strong> tiene acceso, recibirás un código que vence en 5 minutos. Revisa también el correo no deseado.</p>
      : <p>{password ? 'Ingresa con tu correo y contraseña.' : 'Recibe un código de un solo uso. Si usas Somos, escribe tu correo institucional.'}</p>}
    {error && <Alert type="error" showIcon message={error} />}
    <Form form={form} layout="vertical" disabled={!!busy} onFinish={values => submit(step, values)}>
      {!verifying && <Form.Item name="email" label="Correo electrónico" rules={[{ required: true, type: 'email', transform: value => value?.trim(), message: 'Ingresa un correo válido.' }]}>
        <Input autoComplete="username" inputMode="email" autoCapitalize="none" maxLength={254} size="large" />
      </Form.Item>}
      {password && <Form.Item name="password" label="Contraseña" preserve={false} rules={[{ required: true, message: 'Ingresa tu contraseña.' }]}>
        <Input.Password autoComplete="current-password" size="large" />
      </Form.Item>}
      {verifying && <Form.Item name="code" label="Código de 6 dígitos" preserve={false} rules={[{ required: true, pattern: /^\d{6}$/, message: 'Escribe los seis dígitos del código.' }]}>
        <Input ref={codeInput} autoFocus className="login-code" autoComplete="one-time-code" inputMode="numeric" maxLength={6} size="large" />
      </Form.Item>}
      <Button type="primary" htmlType="submit" size="large" block loading={busy === step} icon={step === 'request' && <MailOutlined />}>
        {step === 'request' ? 'Enviar código' : 'Entrar a Pulso'}
      </Button>
      {verifying && <div className="login-code-actions">
        <Button type="link" onClick={() => switchStep('request')}>Cambiar correo</Button>
        <Button type="link" loading={busy === 'request'} disabled={!!busy || seconds > 0} onClick={() => submit('request', { email })}>
          {seconds > 0 ? `Reenviar en ${seconds} s` : 'Reenviar código'}
        </Button>
      </div>}
      {password && <NavLink className="password-recovery-link" to="/recuperar-clave">Olvidé mi contraseña</NavLink>}
      <Button className="login-method" type="link" block onClick={() => switchStep(password ? 'request' : 'password')}>
        {password ? 'Usar código por correo' : 'Usar contraseña'}
      </Button>
    </Form>
  </>;
}
