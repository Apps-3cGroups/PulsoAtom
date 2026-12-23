import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Alert, Button, Form, Input } from 'antd';
import { Brand } from '../components/common';
import { api } from '../services/api';

export default function PasswordAccess({ onComplete }) {
  const location = useLocation();
  const navigate = useNavigate();
  const completing = location.pathname === '/activar-clave';
  const token = new URLSearchParams(location.hash.slice(1)).get('token');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState(null);
  const submit = async values => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const result = await api(completing ? '/auth/password/complete' : '/auth/password/request', {
        method: 'POST', body: completing ? { token, password: values.password } : { email: values.email },
      });
      setMessage(result.message);
      if (completing) { onComplete(); navigate('/activar-clave', { replace: true }); }
    } catch (caught) { setError(caught); } finally { setBusy(false); }
  };
  return <main className="password-access"><Brand /><section className="login-card">
    <h1>{completing ? 'Define tu contraseña' : 'Recuperar contraseña'}</h1>
    {message ? <Alert type="success" showIcon message={message} /> : <>
      <p>{completing ? 'Usa al menos 12 caracteres. Esta será tu contraseña para ingresar a Pulso.' : 'Este enlace es para cuentas propias de Pulso. Si usas Somos, vuelve al ingreso y solicita un código con tu correo institucional.'}</p>
      {error && <Alert type="error" showIcon message={error.message} />}
      {completing && !token ? <Alert type="warning" showIcon message="El enlace está incompleto. Solicita uno nuevo." /> :
        <Form layout="vertical" onFinish={submit} disabled={busy}>
          {completing ? <>
            <Form.Item name="password" label="Nueva contraseña" rules={[{ required: true, min: 12, max: 200, message: 'Usa entre 12 y 200 caracteres.' }]}><Input.Password autoComplete="new-password" maxLength={200} /></Form.Item>
            <Form.Item name="confirmation" label="Repite la contraseña" dependencies={['password']} rules={[{ required: true, message: 'Repite tu contraseña.' }, ({ getFieldValue }) => ({ validator: (_, value) => value === getFieldValue('password') ? Promise.resolve() : Promise.reject(new Error('Las contraseñas no coinciden.')) })]}><Input.Password autoComplete="new-password" maxLength={200} /></Form.Item>
          </> : <Form.Item name="email" label="Correo electrónico" rules={[{ required: true, type: 'email', message: 'Ingresa un correo válido.' }]}><Input autoComplete="email" maxLength={254} /></Form.Item>}
          <Button type="primary" htmlType="submit" block loading={busy}>{completing ? 'Guardar contraseña' : 'Enviar enlace'}</Button>
        </Form>}
      {completing && <Button type="link" disabled={busy} onClick={() => navigate('/recuperar-clave')}>Solicitar otro enlace</Button>}
    </>}
    <Button block style={{ marginTop: 16 }} disabled={busy} onClick={() => navigate('/', { replace: true })}>{completing ? 'Volver al ingreso' : 'Ingresar con código'}</Button>
  </section></main>;
}
