import { useRef, useState } from 'react';
import { Alert, App, Button, Form, Input, Modal, Popconfirm, Space, Table, Tag, Typography } from 'antd';
import Select from '../components/Select';
import { EditOutlined, UserAddOutlined } from '@ant-design/icons';
import { api } from '../services/api';
import { useApi, usePortal } from '../hooks';
import { EmptyState, ErrorState, LoadingState, PageHeading } from '../components/common';
import AppearanceSettings from '../components/AppearanceSettings';

const roles = [{ value: 'supervisor', label: 'Supervisor' }, { value: 'admin', label: 'Administrador' }];
const deliveryLabels = { pending: 'Envío pendiente', accepted: 'Aceptado por el servicio de correo', failed: 'Falló el envío', unconfirmed: 'Envío sin confirmar' };
export default function Access() {
  const { user, bootstrap } = usePortal();
  const canManage = user.role === 'admin' && bootstrap.mode === 'real';
  const request = useApi(canManage ? '/access/users' : null);
  const pending = useRef(new Set());
  const [saving, setSaving] = useState(() => new Set());
  const [error, setError] = useState(null);
  const [editing, setEditing] = useState(null);
  const [setup, setSetup] = useState(null);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [createForm] = Form.useForm();
  const [editForm] = Form.useForm();
  const { message } = App.useApp();
  if (!canManage) return <ErrorState error={{ message: 'Esta sección requiere acceso administrativo en modo real.' }} />;
  if (request.error) return <ErrorState error={request.error} retry={request.reload} />;
  if (!request.data) return <LoadingState />;
  const items = request.data.items;
  const save = async (key, path, options) => {
    if (pending.current.has(key)) return null;
    pending.current.add(key); setSaving(new Set(pending.current)); setError(null);
    try {
      const result = await api(path, options);
      request.setData(previous => ({ ...previous, items: previous.items.some(item => item.id === result.user.id)
        ? previous.items.map(item => item.id === result.user.id ? result.user : item) : [...previous.items, result.user] }));
      if (result.setup) setSetup({ ...result.setup, name: result.user.name, email: result.user.email });
      return result.user;
    } catch (caught) { setError(caught); return null; }
    finally { pending.current.delete(key); setSaving(new Set(pending.current)); }
  };
  const create = async values => {
    const saved = await save('new', '/access/users', { method: 'POST', body: values });
    if (!saved) return;
    createForm.resetFields(); setSearch(''); setPage(Math.ceil((items.length + 1) / 10));
    message.success(saved.provider === 'somos' ? 'Acceso creado. Puede solicitar un código con su correo institucional.' : 'Usuario creado. Puede ingresar con un código o definir una contraseña.');
  };
  const update = async (item, values) => {
    const saved = await save(item.id, `/access/users/${encodeURIComponent(item.id)}`, { method: 'PATCH', body: values });
    if (saved) { setEditing(null); message.success('Acceso actualizado.'); }
  };
  const filtered = items.filter(item => `${item.name} ${item.email || ''}`.toLowerCase().includes(search.toLowerCase()));
  return <div>
    <PageHeading eyebrow="ADMINISTRACIÓN" title="Accesos a Pulso" description="Agrega usuarios y administra sus permisos. Pueden ingresar con un código por correo o con su contraseña." />
    <AppearanceSettings />
    {error && !editing && <Alert type="error" showIcon message={error.message} style={{ marginBottom: 16 }} />}
    <section className="evaluation-card access-create">
      <h2>Agregar usuario</h2>
      <p>Para cuentas de Somos, usa el correo institucional. Las cuentas propias de Pulso también reciben un enlace para definir una contraseña opcional.</p>
      <Form name="create-account" form={createForm} layout="vertical" onFinish={create} initialValues={{ role: 'supervisor' }} disabled={saving.has('new')}>
        <div className="access-create-fields">
          <Form.Item name="name" label="Nombre completo" rules={[{ required: true, whitespace: true, min: 2, max: 100, message: 'Indica el nombre completo.' }]}><Input maxLength={100} autoComplete="off" /></Form.Item>
          <Form.Item name="email" label="Correo electrónico" rules={[{ required: true, type: 'email', message: 'Indica un correo válido.' }]}><Input maxLength={254} autoComplete="off" /></Form.Item>
          <Form.Item name="role" label="Rol" rules={[{ required: true }]}><Select options={roles} /></Form.Item>
        </div>
        <Button type="primary" htmlType="submit" icon={<UserAddOutlined />} loading={saving.has('new')}>Agregar usuario</Button>
      </Form>
    </section>
    <section className="table-panel"><div className="table-panel-head"><h2>Usuarios con acceso</h2><span className="muted small">{items.length} registros</span></div>
      <Input.Search aria-label="Buscar usuario" placeholder="Buscar por nombre o correo" value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} style={{ maxWidth: 400, margin: 16 }} allowClear />
      <Table rowKey="id" dataSource={filtered} scroll={{ x: 850 }} pagination={{ current: page, pageSize: 10, onChange: setPage }} columns={[
        { title: 'Usuario', render: (_, item) => <div><b>{item.name}</b><div className="muted small">{item.email || 'Correo disponible al próximo ingreso'}</div></div> },
        { title: 'Cuenta', render: (_, item) => item.provider === 'local' ? 'Pulso' : 'Somos' },
        { title: 'Rol', render: (_, item) => item.role === 'admin' ? 'Administrador' : 'Supervisor' },
        { title: 'Estado', render: (_, item) => <div>
          <Tag color={!item.active ? 'default' : item.pendingActivation ? 'orange' : 'green'}>{!item.active ? 'Inactivo' : item.pendingActivation ? 'Pendiente de activación' : 'Activo'}</Tag>
          {item.lastOtpDelivery && <div className="muted small">
            Último código · {deliveryLabels[item.lastOtpDelivery.status]} · {new Date(item.lastOtpDelivery.at).toLocaleString('es-HN', { timeZone: bootstrap.timezone })}
          </div>}
        </div> },
        { title: 'Acciones', render: (_, item) => {
          const busy = saving.has(item.id);
          return <Space wrap>
            <Button size="small" icon={<EditOutlined />} disabled={busy || item.sourceManaged} onClick={() => { setError(null); setEditing(item); editForm.setFieldsValue({ name: item.name, role: item.role }); }}>Editar</Button>
            {item.active ? <Popconfirm title="¿Inactivar este acceso?" description={`${item.name} dejará de entrar a Pulso y se cerrarán sus sesiones.`} okText="Inactivar" cancelText="Cancelar" onConfirm={() => update(item, { active: false })}><Button size="small" danger disabled={item.id === user.id || busy || item.sourceManaged} loading={busy}>Inactivar</Button></Popconfirm> : <Button size="small" disabled={busy || item.sourceManaged} loading={busy} onClick={() => update(item, { active: true })}>Activar</Button>}
            {item.provider === 'local' && item.active && <Popconfirm title="¿Generar un nuevo enlace?" description="El enlace anterior dejará de funcionar. La contraseña actual se conserva hasta completar el cambio." okText="Generar" cancelText="Cancelar" onConfirm={() => save(item.id, `/access/users/${encodeURIComponent(item.id)}/password-link`, { method: 'POST', body: {} })}><Button size="small" disabled={busy}>{item.pendingActivation ? 'Reenviar activación' : 'Restablecer contraseña'}</Button></Popconfirm>}
          </Space>;
        } },
      ]} locale={{ emptyText: <EmptyState title="Sin usuarios" description="Agrega un usuario o ajusta la búsqueda." /> }} />
    </section>
    <Modal title="Editar usuario" open={!!editing} onCancel={() => { if (!saving.has(editing?.id)) { setEditing(null); setError(null); } }} onOk={() => editForm.submit()} okText="Guardar" cancelText="Cancelar" confirmLoading={saving.has(editing?.id)} cancelButtonProps={{ disabled: saving.has(editing?.id) }} closable={!saving.has(editing?.id)} maskClosable={!saving.has(editing?.id)}>
      {error && editing && <Alert type="error" showIcon message={error.message} />}
      <Form name="edit-account" form={editForm} layout="vertical" disabled={saving.has(editing?.id)} onFinish={values => update(editing, { ...(editing.provider === 'local' && { name: values.name }), role: values.role })}>
        <Form.Item name="name" label="Nombre completo" rules={[{ required: true, whitespace: true, min: 2, max: 100 }]}><Input disabled={editing?.provider !== 'local'} maxLength={100} /></Form.Item>
        <Form.Item name="role" label="Rol" rules={[{ required: true }]}><Select options={roles} disabled={editing?.id === user.id} /></Form.Item>
      </Form>
    </Modal>
    <Modal title="Enlace para definir contraseña" open={!!setup} onCancel={() => setSetup(null)} footer={<Button type="primary" onClick={() => setSetup(null)}>Cerrar</Button>}>
      {setup && <>
        <Alert showIcon type={setup.delivery === 'sent' ? 'success' : 'warning'} message={setup.delivery === 'sent' ? `Enviamos el enlace a ${setup.email}.` : 'El enlace quedó generado, pero no se pudo enviar el correo. Copia y entrega este enlace directamente a la persona.'} />
        <p>{setup.name} · {setup.email}</p>
        <Typography.Paragraph copyable={{ text: setup.url }} style={{ overflowWrap: 'anywhere' }}>{setup.url}</Typography.Paragraph>
        <p>Vence: {new Date(setup.expiresAt).toLocaleString('es-HN')}. Es de un solo uso.</p>
      </>}
    </Modal>
  </div>;
}
