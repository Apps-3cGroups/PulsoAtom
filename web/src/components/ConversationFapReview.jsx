import { useState } from 'react';
import { Alert, Button, Checkbox, Form, Input, Modal, Radio, Space } from 'antd';
import { useApi } from '../hooks';
import { api, queryString } from '../services/api';
import { EmptyState, ErrorState, LoadingState } from './common';
import Select from './Select';
import { shortageLabels } from './FapShortagePilotResults';

const required = { required: true, message: 'Completa este campo.' };
const codeRule = max => ({ pattern: new RegExp(`^\\s*[a-zA-Z0-9_-]{1,${max}}\\s*$`), message: 'Ingresa un código válido.' });
const hondurasTime = value => `${value.length === 16 ? `${value}:00` : value}-06:00`;

export default function ConversationFapReview({ conversation, clock, onCancel, onSaved }) {
  const endpoint = `/conversations/${encodeURIComponent(conversation.id)}/fap-shortages`;
  const request = useApi(endpoint);
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [mode, setMode] = useState('name');
  const [matchPath, setMatchPath] = useState(null);
  const matchRequest = useApi(matchPath, { timeoutMs: 85000 });
  const candidateId = Form.useWatch('candidateId', form);
  const attachCoverage = Form.useWatch('attachCoverage', form);
  const matchId = Form.useWatch('matchId', form);
  const items = request.data?.items || [];
  const selected = items.length === 1 ? items[0] : items.find(item => item.id === candidateId);
  const message = selected && conversation.messages.find(row => String(row.id) === selected.messageId);
  const byName = mode === 'name';
  const matches = matchPath && matchRequest.dataPath === matchPath && !matchRequest.loading && !matchRequest.error
    ? matchRequest.data : null;
  const matchChoices = matches && !matches.truncated ? matches.items : [];
  const canSave = !!selected && (!byName || matches && (!matchChoices.length || matchChoices.some(item => item.id === matchId)));
  const scope = values => ({ candidateId: selected.id, unit: values.unit.trim(), branch: values.branch?.trim() || undefined });
  const resetMatches = () => { setMatchPath(null); form.setFieldValue('matchId', undefined); setError(null); };
  const lookup = async () => {
    let values;
    try { values = await form.validateFields(['unit', 'branch', 'productName']); } catch { return; }
    if (!selected) return;
    form.setFieldValue('matchId', undefined);
    setError(null);
    const path = `${endpoint}/matches?${queryString({ ...scope(values), productName: values.productName.trim() })}`;
    if (path === matchPath) matchRequest.reload();
    else setMatchPath(path);
  };
  const submit = async () => {
    if (!canSave) return;
    let values;
    try { values = await form.validateFields(); } catch { return; }
    setSaving(true); setError(null);
    try {
      const product = byName ? { productName: values.productName.trim(), matchId: values.matchId }
        : { regionalProductCode: values.regionalProductCode.trim(),
          ...(values.attachCoverage && { coverage: { from: hondurasTime(values.from),
            through: hondurasTime(values.through), reference: values.reference.trim() } }) };
      await api(endpoint, { method: 'POST', timeoutMs: 85000, body: {
        ...scope(values), ...product,
      } });
      onSaved();
    } catch (reason) { setError(reason); } finally { setSaving(false); }
  };
  return <Modal open title="Validar faltante en FA Procesos" width={680} onCancel={() => { if (!saving) onCancel(); }}
    onOk={submit} okText={byName && matches && !matchChoices.length ? 'Guardar pendiente' : 'Verificar y guardar'}
    cancelText="Cerrar" confirmLoading={saving} okButtonProps={{ disabled: !canSave }}
    cancelButtonProps={{ disabled: saving }} maskClosable={!saving}>
    {request.error ? <ErrorState error={request.error} retry={request.reload} /> : request.loading ? <LoadingState />
      : !items.length ? <EmptyState title="Sin faltantes para validar"
        description="La conversación debe tener un faltante detectado en la evaluación vigente y el autor del mensaje debe estar vinculado a FA Procesos." />
        : <Form name="conversation-fap-review" layout="vertical" form={form} disabled={saving}
          onValuesChange={changed => {
            if (['candidateId', 'unit', 'branch', 'productName'].some(key => Object.hasOwn(changed, key))) resetMatches();
          }}>
          {items.length > 1 && <Form.Item name="candidateId" label="Faltante detectado" rules={[required]}>
            <Select options={items.map(item => ({ value: item.id,
              label: `${shortageLabels[item.type]} · ${clock.dateTime(item.reportedAt)} · ${item.faUsername}` }))} />
          </Form.Item>}
          {selected && <div className="evidence-quote">
            <b>{shortageLabels[selected.type]} · {selected.faUsername}</b>
            <div className="muted">{clock.dateTime(selected.reportedAt)} · Inicio de la ventana de 48 horas</div>
            {message && <p>{message.text}</p>}
          </div>}
          <Space wrap align="start">
            <Form.Item name="unit" label="Unidad de negocio" rules={[required, codeRule(24)]}>
              <Input maxLength={24} placeholder="Ej. FA" />
            </Form.Item>
            <Form.Item name="branch" label="Sucursal (opcional)" rules={[codeRule(24)]} extra="Vacío consulta toda la unidad.">
              <Input maxLength={24} />
            </Form.Item>
          </Space>
          <Form.Item label="Buscar producto por">
            <Radio.Group value={mode} onChange={event => { setMode(event.target.value); resetMatches(); }}>
              <Radio.Button value="name">Nombre</Radio.Button>
              <Radio.Button value="code">Código regional</Radio.Button>
            </Radio.Group>
          </Form.Item>
          {byName ? <>
            <Space wrap align="start">
              <Form.Item name="productName" label="Nombre del producto" rules={[{ ...required, min: 3, whitespace: true }]}>
                <Input maxLength={160} placeholder="Ej. Tirzepatida" />
              </Form.Item>
              <Form.Item label=" ">
                <Button onClick={lookup} loading={matchRequest.loading} disabled={!selected}>Buscar en OneLake</Button>
              </Form.Item>
            </Space>
            {matchRequest.error && matchPath && <ErrorState error={matchRequest.error} retry={matchRequest.reload} />}
            {matches?.truncated && <Alert showIcon type="warning" message="OneLake limitó la búsqueda. Puedes acotarla por sucursal." />}
            {matches && !matches.truncated && (matchChoices.length ? <Form.Item name="matchId" label="Registro de FA Procesos" rules={[required]}>
              <Select options={matchChoices.map(item => ({ value: item.id,
                label: [item.product, item.regionalProductCode && `Código ${item.regionalProductCode}`,
                  item.branch, `#${item.recordId}`, clock.dateTime(item.enteredAt)].filter(Boolean).join(' · ') }))} />
            </Form.Item> : <Alert showIcon type="info" message={matches.reason === 'fuera_de_retencion'
              ? 'La fecha quedó fuera de los días publicados en OneLake.' : 'Sin coincidencias por nombre en las 48 horas.'}
              description="Puedes guardar el caso como pendiente." />)}
          </> : <>
            <Form.Item name="regionalProductCode" label="Código regional de producto" rules={[required, codeRule(40)]}>
              <Input maxLength={40} />
            </Form.Item>
            <Form.Item name="attachCoverage" valuePropName="checked">
              <Checkbox>Adjuntar confirmación de cobertura de BI</Checkbox>
            </Form.Item>
          </>}
          {!byName && attachCoverage && <>
            <p className="muted">Usa la referencia de BI que confirma la carga completa para el alcance consultado. Ingresa las fechas en hora de Honduras.</p>
            <Space wrap align="start">
              <Form.Item name="from" label="Cobertura desde" rules={[required]}><Input type="datetime-local" step={1} /></Form.Item>
              <Form.Item name="through" label="Cobertura hasta" rules={[required]}><Input type="datetime-local" step={1} /></Form.Item>
            </Space>
            <Form.Item name="reference" label="Referencia de BI" rules={[{ ...required, whitespace: true, min: 3 }]}>
              <Input maxLength={200} />
            </Form.Item>
          </>}
        </Form>}
    {error && <Alert type="error" showIcon message={error.message} />}
  </Modal>;
}
