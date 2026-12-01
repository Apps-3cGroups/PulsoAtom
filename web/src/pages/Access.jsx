import { useRef, useState } from 'react';
import { Alert, App, Button, Form, Input, Popconfirm, Table, Tag } from 'antd';
import Select from '../components/Select';
import { SearchOutlined, UserAddOutlined } from '@ant-design/icons';
import { api } from '../services/api';
import { useApi, usePortal } from '../hooks';
import { EmptyState, ErrorState, LoadingState, PageHeading } from '../components/common';

import AppearanceSettings from '../components/AppearanceSettings';

const roles = [{ value: 'supervisor', label: 'Supervisor' }, { value: 'admin', label: 'Administrador' }];
const pageSize = 10;

export default function Access() {
  const { user, bootstrap } = usePortal();
  const canManage = user.role === 'admin' && bootstrap.mode === 'real';
  const request = useApi(canManage ? '/access/grants' : null);
  const [found, setFound] = useState(null);
  const [searching, setSearching] = useState(false);
  const pending = useRef(new Set());
  const [saving, setSaving] = useState(() => new Set());
  const [error, setError] = useState(null);
  const [selectedRole, setSelectedRole] = useState(null);
  const [page, setPage] = useState(1);
  const { message } = App.useApp();
  if (!canManage) return <ErrorState error={{ message: 'Esta sección requiere acceso administrativo en modo real.' }} />;
  if (request.error) return <ErrorState error={request.error} retry={request.reload} />;
  if (!request.data) return <LoadingState />;
  const { items } = request.data;
  const existingGrant = found && items.find(item => String(item.externalId) === String(found.id));
  const role = selectedRole ?? existingGrant?.role ?? 'supervisor';
  const foundSaving = found && saving.has(String(found.id));
  const lookup = async ({ username }) => {
    if (searching || found && pending.current.has(String(found.id))) return;
    setSearching(true); setError(null); setFound(null); setSelectedRole(null);
    try { const result = await api('/access/lookup', { method: 'POST', body: { username } }); setFound(result.user); }
    catch (caught) { setError(caught); } finally { setSearching(false); }
  };
  const save = async (externalId, path, options) => {
    const key = String(externalId);
    if (pending.current.has(key)) return null;
    pending.current.add(key); setSaving(new Set(pending.current)); setError(null);
    try {
      const { grant } = await api(path, options);
      request.setData(previous => ({
        ...previous,
        items: previous.items.some(item => item.id === grant.id)
          ? previous.items.map(item => item.id === grant.id ? grant : item)
          : [...previous.items, grant],
      }));
      return grant;
    } catch (caught) {
      setError(caught); return null;
    } finally {
      pending.current.delete(key); setSaving(new Set(pending.current));
    }
  };
  const grant = async () => {
    const saved = await save(found.id, '/access/grants', { method: 'POST', body: { externalId: found.id, role } });
    if (!saved) return;
    const index = items.findIndex(item => item.id === saved.id);
    setPage(Math.floor((index < 0 ? items.length : index) / pageSize) + 1);
    setFound(null);
    message.success('Acceso guardado.');
  };
  const update = async (item, changes) => {
    const saved = await save(item.externalId, `/access/grants/${encodeURIComponent(item.id)}`, { method: 'PATCH', body: changes });
    if (saved) message.success('Acceso actualizado.');
  };
  return <div>
    <PageHeading eyebrow="ADMINISTRACIÓN" title="Accesos a Pulso" description="Usa las credenciales de Somos3C y asigna aquí los permisos de Pulso." />
    <AppearanceSettings />
    {error && <Alert type="error" showIcon message={error.message} style={{ marginBottom: 16 }} />}
    <section className="evaluation-card access-create">
      <h2>Agregar acceso</h2>
      <p>Busca el correo exacto de Somos3C. Su contraseña no se guarda en Pulso.</p>
      <Form layout="inline" onFinish={lookup} className="access-lookup">
        <Form.Item name="username" rules={[{ required: true, type: 'email', message: 'Indica un correo válido.' }]}><Input placeholder="Correo de Somos3C" aria-label="Correo de Somos3C" maxLength={254} disabled={searching || foundSaving} /></Form.Item>
        <Button htmlType="submit" icon={<SearchOutlined />} loading={searching} disabled={foundSaving}>Buscar</Button>
      </Form>
      {found && <div className="access-found"><div><b>{found.name}</b><span>{found.username} · {found.active ? 'Activo en Somos3C' : 'Inactivo en Somos3C'}</span>{found.changeRequired && <Tag color="orange">Debe cambiar su clave en Somos3C</Tag>}{found.blocked && <Tag color="red">Cuenta bloqueada en Somos3C</Tag>}</div><Select aria-label="Rol en Pulso" value={role} onChange={setSelectedRole} options={roles} disabled={foundSaving} style={{ width: 160 }} /><Button type="primary" icon={<UserAddOutlined />} loading={foundSaving} disabled={!found.active || found.blocked} onClick={grant}>{existingGrant ? 'Actualizar acceso' : 'Dar acceso'}</Button></div>}
    </section>
    <section className="table-panel"><div className="table-panel-head"><h2>Usuarios con acceso</h2><span className="muted small">{items.length} registros</span></div>
      <Table rowKey="id" dataSource={items} pagination={{ current: page, pageSize, onChange: setPage }} columns={[
        { title: 'Usuario', dataIndex: 'name' },
        { title: 'Rol', render: (_, item) => <Select aria-label={`Rol de ${item.name}`} value={item.role} options={roles} disabled={saving.has(String(item.externalId)) || item.id === user.id} loading={saving.has(String(item.externalId))} onChange={value => update(item, { role: value })} style={{ width: 160 }} /> },
        { title: 'Estado', render: (_, item) => <Tag color={item.active ? 'green' : 'default'}>{item.active ? 'Activo' : 'Inactivo'}</Tag> },
        { title: 'Acceso', render: (_, item) => {
          const busy = saving.has(String(item.externalId));
          return item.active ? <Popconfirm title="¿Inactivar este acceso?" description={`${item.name} dejará de entrar a Pulso.`} okText="Inactivar" cancelText="Cancelar" onConfirm={() => update(item, { active: false })}><Button size="small" danger loading={busy} disabled={item.id === user.id || busy}>Inactivar</Button></Popconfirm> : <Button size="small" loading={busy} disabled={busy} onClick={() => update(item, { active: true })}>Activar</Button>;
        } },
      ]} locale={{ emptyText: <EmptyState title="Sin accesos asignados" description="Busca un usuario de Somos3C para darle acceso a Pulso." /> }} />
    </section>
  </div>;
}
