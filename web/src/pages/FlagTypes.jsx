import { useState } from 'react';
import { Alert, App, Button, Form, Input, Modal, Switch, Table, Tag } from 'antd';
import { EditOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import Select from '../components/Select';
import { PageHeading, ErrorState, EmptyState, tableLoading } from '../components/common';
import FlagTypeIcon from '../components/FlagTypeIcon';
import { useApi, usePortal } from '../hooks';
import { api } from '../services/api';
import { behaviorLabels } from '../services/flagTypes';

const editable = item => Object.fromEntries(['name', 'icon', 'color', 'behavior', 'active'].map(key => [key, item[key]]));
export default function FlagTypes() {
  const { user, refreshBootstrap } = usePortal();
  const canEdit = user.role === 'admin';
  const { message, modal } = App.useApp();
  const request = useApi('/flag-types');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const saved = item => {
    request.setData(current => ({ ...current, items: current.items.some(row => row.id === item.id)
      ? current.items.map(row => row.id === item.id ? { ...row, ...item } : row) : [...current.items, { ...item, variables: 0 }] }));
    refreshBootstrap();
  };
  const changeStatus = item => modal.confirm({ title: `${item.active ? 'Inactivar' : 'Activar'} ${item.name}`,
    content: item.active ? 'Dejará de estar disponible para nuevas asignaciones. Los flags que ya lo usan y su historial conservarán el tipo y su ícono.' : 'Estará disponible al crear o editar flags.',
    okText: item.active ? 'Inactivar' : 'Activar', cancelText: 'Cancelar',
    onOk: async () => {
      setBusy(true);
      try {
        const result = await api(`/flag-types/${item.id}`, { method: 'PATCH', body: { ...editable(item), active: !item.active, expectedVersion: item.version } });
        saved(result.item); message.success(`Tipo ${result.item.active ? 'activado' : 'inactivado'}.`);
      } catch (error) { message.error(error.message); if (error.code === 'VERSION_CONFLICT') request.reload(); throw error; }
      finally { setBusy(false); }
    },
  });
  const normalized = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const items = (request.data?.items || []).filter(item => normalized(item.name).includes(normalized(search)) && (status === 'all' || item.active === (status === 'active')));
  const columns = [
    { title: 'TIPO DE FLAG', dataIndex: 'name', render: (_, item) => <span className="type-choice"><FlagTypeIcon type={item} /><b>{item.name}</b></span> },
    { title: 'IMPACTO EN INDICADORES', dataIndex: 'behavior', render: value => behaviorLabels[value] },
    { title: 'VARIABLES ASIGNADAS', dataIndex: 'variables', width: 170 },
    { title: 'ESTADO', dataIndex: 'active', width: 120, render: active => <Tag color={active ? 'green' : undefined}>{active ? 'Activo' : 'Inactivo'}</Tag> },
    ...(canEdit ? [{ title: 'ACCIONES', key: 'actions', width: 220, render: (_, item) => <div className="row-actions">
      <Button icon={<EditOutlined />} disabled={busy} onClick={() => setEditing(item)} aria-label={`Editar tipo ${item.name}`}>Editar</Button>
      <Button disabled={busy} danger={item.active} onClick={() => changeStatus(item)} aria-label={`${item.active ? 'Inactivar' : 'Activar'} tipo ${item.name}`}>{item.active ? 'Inactivar' : 'Activar'}</Button>
    </div> }] : []),
  ];
  return <section>
    <PageHeading eyebrow="CONFIGURACIÓN DE CALIDAD" title="Tipos de flags" description="Define las clasificaciones y los íconos que se muestran en el dashboard y las conversaciones."
      actions={canEdit ? <Button type="primary" icon={<PlusOutlined />} disabled={!request.data} onClick={() => setEditing('new')}>Agregar tipo</Button> : <Tag>Acceso de consulta</Tag>} />
    <Alert className="flag-types-note" type="info" showIcon message="Los cambios de nombre, ícono y color se reflejan al actualizar el portal. Inactivar un tipo impide nuevas asignaciones y conserva los flags existentes." />
    <div className="flag-types-toolbar"><Input prefix={<SearchOutlined />} placeholder="Buscar tipo de flag…" aria-label="Buscar tipo de flag" allowClear value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} />
      <Select aria-label="Estado del tipo de flag" value={status} onChange={value => { setStatus(value); setPage(1); }} options={[{ value: 'all', label: 'Todos los estados' }, { value: 'active', label: 'Activos' }, { value: 'inactive', label: 'Inactivos' }]} /></div>
    {request.error ? <ErrorState error={request.error} retry={request.reload} /> : <section className="table-panel"><Table rowKey="id" columns={columns} dataSource={items} loading={tableLoading(request.loading)} scroll={{ x: 850 }}
      pagination={{ current: Math.min(page, Math.max(1, Math.ceil(items.length / 10))), pageSize: 10, onChange: setPage, showSizeChanger: false }} locale={{ emptyText: <EmptyState title="No hay tipos con estos filtros" description="Prueba otro nombre o estado." /> }} /></section>}
    {editing && <TypeEditor key={`${editing.id || 'new'}:${editing.version || 0}`} item={editing === 'new' ? null : editing} icons={request.data.icons} colors={request.data.colors}
      onClose={() => setEditing(null)} onSaved={item => { saved(item); setEditing(null); }} onConflict={request.reload} />}
  </section>;
}

function TypeEditor({ item, icons, colors, onClose, onSaved, onConflict }) {
  const [form] = Form.useForm();
  const values = Form.useWatch([], form);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const { message } = App.useApp();
  const initial = item ? editable(item) : { name: '', icon: 'circle', color: colors[0].value, behavior: 'normal', active: true };
  const preview = { ...initial, ...values };
  const save = async () => {
    let input; try { input = await form.validateFields(); } catch { return; }
    setSaving(true); setError(null);
    try {
      const result = await api(item ? `/flag-types/${item.id}` : '/flag-types', { method: item ? 'PATCH' : 'POST', body: { ...input, ...(item ? { expectedVersion: item.version } : {}) } });
      message.success(`Tipo ${item ? 'actualizado' : 'creado'}.`); onSaved(result.item);
    } catch (error) { setError(error); if (error.code === 'VERSION_CONFLICT') onConflict(); }
    finally { setSaving(false); }
  };
  return <Modal open title={item ? 'Editar tipo de flag' : 'Agregar tipo de flag'} onCancel={onClose} closable={!saving} maskClosable={!saving}
    footer={<><Button disabled={saving} onClick={onClose}>Cancelar</Button><Button type="primary" loading={saving} onClick={save}>Guardar tipo</Button></>}>
    {error && <Alert type="error" showIcon message={error.message} description={error.code === 'VERSION_CONFLICT' ? 'Cierra y vuelve a abrir el registro para tomar la versión actual.' : undefined} />}
    <div className="type-preview" aria-label="Vista previa del tipo"><FlagTypeIcon type={{ ...preview, name: preview.name || 'Nuevo tipo' }} /><strong>{preview.name || 'Nuevo tipo'}</strong></div>
    <Form form={form} layout="vertical" initialValues={initial} disabled={saving}>
      <Form.Item name="name" label="Nombre del tipo" rules={[{ required: true, min: 3, max: 80, whitespace: true, message: 'Escribe un nombre de 3 a 80 caracteres.' }]}><Input maxLength={80} placeholder="Ej. Oportunidad de mejora" /></Form.Item>
      <div className="form-two-columns"><Form.Item name="icon" label="Ícono" rules={[{ required: true }]}><Select aria-label="Ícono del tipo" options={icons.map(icon => ({ value: icon.value, label: <span className="type-choice"><FlagTypeIcon type={{ name: icon.label, icon: icon.value, color: preview.color }} />{icon.label}</span> }))} /></Form.Item>
        <Form.Item name="color" label="Color" rules={[{ required: true }]}><Select aria-label="Color del tipo" options={colors.map(color => ({ value: color.value, label: <span className="type-choice"><FlagTypeIcon type={{ name: color.label, icon: 'circle', color: color.value }} />{color.label}</span> }))} /></Form.Item></div>
      <Form.Item name="behavior" label="Impacto en indicadores" extra={item ? 'Es permanente para conservar el significado de las evaluaciones. Para otro impacto, crea un tipo nuevo.' : 'Define cómo se cuenta en los indicadores y su prioridad de atención.'} rules={[{ required: true }]}><Select disabled={!!item || saving} options={Object.entries(behaviorLabels).map(([value, label]) => ({ value, label }))} /></Form.Item>
      <Form.Item name="active" label="Disponible para nuevas asignaciones" valuePropName="checked"><Switch /></Form.Item>
    </Form>
  </Modal>;
}
