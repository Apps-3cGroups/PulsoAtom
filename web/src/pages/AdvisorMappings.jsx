import { useRef, useState } from 'react';
import { Alert, App, Button, Form, Input, Modal, Popconfirm, Space, Table, Tag } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import Select from '../components/Select';
import AdvisorFapShortages from '../components/AdvisorFapShortages';
import { EmptyState, ErrorState, LoadingState, PageHeading } from '../components/common';
import { useApi, usePortal } from '../hooks';
import { api } from '../services/api';

const endpoint = '/advisor-mappings';

function AdvisorMappingForm({ item, countries, onCancel, onSave, onRefresh, saving, error }) {
  const [form] = Form.useForm();
  const directory = useApi(`${endpoint}/atom-advisors`);
  const advisors = directory.data?.items ?? [];
  const options = advisors.map(advisor => ({
    value: advisor.id,
    label: `${advisor.name} · Atom ${advisor.id}${advisor.countries.length ? ` · ${advisor.countries.join(', ')}` : ''}${advisor.active ? '' : ' · Inactivo'}`,
  }));
  if (item.atomAdvisorId && !options.some(option => option.value === item.atomAdvisorId)) {
    options.push({ value: item.atomAdvisorId, label: `${item.atomAdvisorName || 'Asesor guardado'} · Atom ${item.atomAdvisorId}` });
  }
  return <Modal open title={item.id ? 'Editar vínculo de asesor' : 'Agregar vínculo de asesor'} okText="Guardar"
    cancelText="Cancelar" onCancel={onCancel} onOk={() => form.submit()} confirmLoading={saving} closable={!saving} maskClosable={!saving}
    cancelButtonProps={{ disabled: saving }}>
    {error && <Alert type="error" showIcon message={error.message}
      action={error.code === 'VERSION_CONFLICT' ? <Button size="small" onClick={onRefresh}>Actualizar listado</Button> : undefined} />}
    <Form form={form} layout="vertical" disabled={saving} initialValues={item} onFinish={onSave}>
      <Form.Item name="country" label="País" rules={[{ required: true, message: 'Selecciona el país.' }]}>
        <Select aria-label="País" options={countries} placeholder="Selecciona el país" />
      </Form.Item>
      <Form.Item name="faUsername" label="Usuario de FA Procesos" rules={[{ required: true, whitespace: true, message: 'Ingresa el usuario de FA Procesos.' }]}>
        <Input maxLength={128} autoComplete="off" />
      </Form.Item>
      <Form.Item name="atomAdvisorId" label="Asesor de Atom" extra="Puedes dejarlo pendiente hasta confirmar quién usa esta cuenta de FA Procesos.">
        <Select aria-label="Asesor de Atom" options={options} placeholder="Busca por nombre o ID de Atom" showSearch optionFilterProp="label"
          allowClear loading={directory.loading} disabled={directory.loading || !!directory.error} />
      </Form.Item>
      {directory.error && <Alert type="warning" showIcon message={directory.error.message}
        action={<Button size="small" onClick={directory.reload}>Reintentar</Button>} />}
      <Form.Item name="faUserKey" label="Clave de usuario de FA (opcional)" extra="Ingresa key_codigo_usuario cuando FA confirme la clave.">
        <Input maxLength={128} autoComplete="off" />
      </Form.Item>
    </Form>
  </Modal>;
}

export default function AdvisorMappings() {
  const { user, bootstrap } = usePortal();
  const canManage = user.role === 'admin' && bootstrap.mode === 'real';
  const request = useApi(canManage ? endpoint : null);
  const { message } = App.useApp();
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(null);
  const [consulting, setConsulting] = useState(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState(null);
  const [listError, setListError] = useState(null);
  const pending = useRef(false);
  if (!canManage) return <ErrorState error={{ message: 'Esta sección requiere acceso administrativo en modo real.' }} />;
  if (request.error) return <ErrorState error={request.error} retry={request.reload} />;
  if (!request.data) return <LoadingState />;

  const countries = (bootstrap.countries ?? []).map(country => ({ value: country.code, label: country.name }));
  for (const { country } of request.data.items) {
    if (!countries.some(option => option.value === country)) countries.push({ value: country, label: country });
  }
  const items = request.data.items.filter(item => [item.country, item.atomAdvisorName, item.atomAdvisorId, item.faUsername, item.faUserKey]
    .some(value => value?.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())));
  const open = (item = {}) => { setFormError(null); setEditing(item); };

  const save = async (id, body, onError) => {
    if (pending.current) return false;
    pending.current = true; setSaving(true); onError(null);
    try {
      const { item } = await api(id ? `${endpoint}/${encodeURIComponent(id)}` : endpoint, { method: id ? 'PATCH' : 'POST', body });
      request.setData(current => ({
        items: [...current.items.filter(row => row.id !== item.id), item]
          .sort((a, b) => a.country.localeCompare(b.country) || a.faUsername.localeCompare(b.faUsername)),
      }));
      return true;
    } catch (error) {
      onError(error);
      return false;
    } finally {
      pending.current = false; setSaving(false);
    }
  };
  const saveForm = async values => {
    const stored = await save(editing.id, {
      country: values.country, atomAdvisorId: values.atomAdvisorId ?? null,
      faUsername: values.faUsername.trim(), faUserKey: values.faUserKey?.trim() || null,
      ...(editing.id ? { expectedVersion: editing.version } : {}),
    }, setFormError);
    if (stored) { setEditing(null); message.success('Vínculo guardado.'); }
  };
  const setActive = async (item, active) => {
    const stored = await save(item.id, { active, expectedVersion: item.version }, setListError);
    if (stored) message.success(active ? 'Vínculo activado.' : 'Vínculo inactivado.');
  };
  const refresh = () => { setEditing(null); setListError(null); request.reload(); };

  return <div>
    <PageHeading eyebrow="ADMINISTRACIÓN" title="Catálogo de asesores" description="Vincula al asesor de Atom con su cuenta de FA Procesos." />
    <section className="table-panel">
      <div className="table-panel-head">
        <h2>Vínculos de asesores</h2>
        <Space wrap>
          <Input aria-label="Buscar vínculos" placeholder="Buscar asesor o usuario FA" allowClear value={query} onChange={event => setQuery(event.target.value)} />
          <Button type="primary" icon={<PlusOutlined />} disabled={saving} onClick={() => open()}>Agregar vínculo</Button>
        </Space>
      </div>
      {listError && <Alert type="error" showIcon message={listError.message}
        action={listError.code === 'VERSION_CONFLICT' ? <Button size="small" onClick={refresh}>Actualizar listado</Button> : undefined} />}
      <Table rowKey="id" dataSource={items} pagination={{ pageSize: 10 }} scroll={{ x: 'max-content' }} columns={[
        { title: 'País', dataIndex: 'country', render: value => countries.find(option => option.value === value)?.label || value },
        { title: 'Asesor de Atom', render: (_, item) => item.atomAdvisorId ? <>{item.atomAdvisorName} <span className="muted small">· {item.atomAdvisorId}</span></> : <span className="muted">Pendiente de vincular</span> },
        { title: 'Usuario de FA Procesos', render: (_, item) => <>{item.faUsername}{item.faUserKey && <div className="muted small">Clave · {item.faUserKey}</div>}</> },
        { title: 'Estado', render: (_, item) => item.active ? <Tag color="green">Activo</Tag> : item.atomAdvisorId ? <Tag>Inactivo</Tag> : <Tag color="orange">Pendiente</Tag> },
        { title: 'Acciones', render: (_, item) => <Space wrap>
          <Button size="small" disabled={saving} onClick={() => open(item)}>Editar</Button>
          <Button size="small" disabled={saving || !item.active} onClick={() => setConsulting(item)}>Consultar FAP</Button>
          {item.active
            ? <Popconfirm title="¿Inactivar este vínculo?" okText="Inactivar" cancelText="Cancelar" onConfirm={() => setActive(item, false)}>
              <Button size="small" danger disabled={saving}>Inactivar</Button>
            </Popconfirm>
            : <Button size="small" disabled={saving || !item.atomAdvisorId} onClick={() => setActive(item, true)}>Activar</Button>}
        </Space> },
      ]} locale={{ emptyText: <EmptyState title={query.trim() ? 'No se encontraron vínculos' : 'Sin vínculos de asesores'}
        description={query.trim() ? 'Prueba con otro nombre, ID o usuario de FA Procesos.' : 'Agrega una cuenta de FA Procesos para comenzar.'} /> }} />
    </section>
    {editing && <AdvisorMappingForm item={editing} countries={countries} saving={saving} onSave={saveForm}
      onCancel={() => { if (!saving) setEditing(null); }}
      onRefresh={refresh} error={formError} />}
    {consulting && <AdvisorFapShortages advisor={consulting} timezone={bootstrap.timezone} onClose={() => setConsulting(null)} />}
  </div>;
}
