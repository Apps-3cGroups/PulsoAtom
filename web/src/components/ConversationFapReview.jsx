import { useState } from 'react';
import { Alert, Checkbox, Form, Input, Modal, Space } from 'antd';
import { useApi } from '../hooks';
import { api } from '../services/api';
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
  const candidateId = Form.useWatch('candidateId', form);
  const attachCoverage = Form.useWatch('attachCoverage', form);
  const items = request.data?.items || [];
  const selected = items.length === 1 ? items[0] : items.find(item => item.id === candidateId);
  const message = selected && conversation.messages.find(row => String(row.id) === selected.messageId);
  const submit = async () => {
    let values;
    try { values = await form.validateFields(); } catch { return; }
    if (!selected) return;
    setSaving(true); setError(null);
    try {
      await api(endpoint, { method: 'POST', timeoutMs: 85000, body: {
        candidateId: selected.id, unit: values.unit.trim(), regionalProductCode: values.regionalProductCode.trim(),
        ...(values.branch?.trim() && { branch: values.branch.trim() }),
        ...(values.attachCoverage && { coverage: { from: hondurasTime(values.from),
          through: hondurasTime(values.through), reference: values.reference.trim() } }),
      } });
      onSaved();
    } catch (reason) { setError(reason); } finally { setSaving(false); }
  };
  return <Modal open title="Validar faltante en FA Procesos" width={680} onCancel={() => { if (!saving) onCancel(); }}
    onOk={submit} okText="Verificar y guardar" cancelText="Cerrar" confirmLoading={saving}
    okButtonProps={{ disabled: !selected }} cancelButtonProps={{ disabled: saving }} maskClosable={!saving}>
    {request.error ? <ErrorState error={request.error} retry={request.reload} /> : request.loading ? <LoadingState />
      : !items.length ? <EmptyState title="Sin faltantes para validar"
        description="La conversación debe tener un faltante detectado en la evaluación vigente y el autor del mensaje debe estar vinculado a FA Procesos." />
        : <Form name="conversation-fap-review" layout="vertical" form={form}>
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
            <Form.Item name="regionalProductCode" label="Código regional de producto" rules={[required, codeRule(40)]}>
              <Input maxLength={40} />
            </Form.Item>
            <Form.Item name="branch" label="Sucursal (opcional)" rules={[codeRule(24)]} extra="Vacío consulta toda la unidad.">
              <Input maxLength={24} />
            </Form.Item>
          </Space>
          <Form.Item name="attachCoverage" valuePropName="checked">
            <Checkbox>Adjuntar confirmación de cobertura de BI</Checkbox>
          </Form.Item>
          {attachCoverage && <>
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
