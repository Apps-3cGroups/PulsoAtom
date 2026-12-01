import { useState } from 'react';
import { Alert, Button, Form, Input, Modal, Space, Table, Tabs } from 'antd';
import { useApi } from '../hooks';
import { defaultDateRange, previousDate } from '../services/dateRange';
import { EmptyState, ErrorState, LoadingState } from './common';

const value = text => text || '—';
const columns = [
  { title: 'Faltante', dataIndex: 'recordId', render: value },
  { title: 'Fecha de ingreso', dataIndex: 'enteredAt', render: text => value(text?.replace('T', ' ')) },
  { title: 'Unidad / sucursal', render: (_, item) => `${value(item.unit)} / ${value(item.branch)}` },
  { title: 'Producto', render: (_, item) => <>{value(item.product)}{item.regionalProductCode && <div className="muted small">Código · {item.regionalProductCode}</div>}</> },
  { title: 'Razón', dataIndex: 'reason', render: value },
  { title: 'Acción', dataIndex: 'action', render: value },
];

export default function AdvisorFapShortages({ advisor, timezone, onClose }) {
  return <Modal open width={900} title={`Faltantes en FA Procesos · ${advisor.faUsername}`}
    onCancel={onClose} footer={<Button onClick={onClose}>Cerrar</Button>}>
    <Tabs items={[
      { key: 'day', label: 'Registros por día', children: <DailyShortages advisor={advisor} timezone={timezone} /> },
      { key: 'window', label: 'Verificar 48 horas', children: <ShortageWindow advisor={advisor} /> },
    ]} />
  </Modal>;
}

function DailyShortages({ advisor, timezone }) {
  const today = defaultDateRange(undefined, timezone).to;
  const lastDay = previousDate(today, 1);
  const firstDay = previousDate(today, 7);
  const endpoint = `/advisor-mappings/${encodeURIComponent(advisor.id)}/fap-shortages`;
  const [path, setPath] = useState(() => `${endpoint}?date=${lastDay}`);
  const request = useApi(path, { timeoutMs: 85000 });
  const data = request.dataPath === path ? request.data : null;
  const consult = ({ date, unit }) => {
    const query = new URLSearchParams({ date });
    if (unit?.trim()) query.set('unit', unit.trim());
    const next = `${endpoint}?${query}`;
    if (next === path) request.reload();
    else setPath(next);
  };
  return <>
    <Form name="fap-shortages-day" layout="vertical" initialValues={{ date: lastDay }} onFinish={consult}>
      <Space wrap align="start">
        <Form.Item name="date" label="Fecha en OneLake" rules={[{ required: true, message: 'Selecciona una fecha.' }]}>
          <Input type="date" min={firstDay} max={lastDay} />
        </Form.Item>
        <Form.Item name="unit" label="Unidad de negocio (opcional)"
          rules={[{ pattern: /^\s*[a-zA-Z0-9_-]{1,24}\s*$/, message: 'Ingresa el código de unidad de negocio.' }]}>
          <Input maxLength={24} placeholder="Código de unidad" />
        </Form.Item>
        <Form.Item label=" ">
          <Button type="primary" htmlType="submit" loading={request.loading}>Consultar</Button>
        </Form.Item>
      </Space>
    </Form>
    {request.error ? <ErrorState error={request.error} retry={request.reload} />
      : request.loading || !data ? <LoadingState />
        : <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          {data.ambiguous && <Alert type="warning" showIcon message="Hay más de una unidad o clave en el resultado."
            description="Confirma la unidad y la cuenta de FA antes de atribuir estos registros al asesor." />}
          {data.truncated && <Alert type="warning" showIcon message="OneLake limitó el número de registros."
            description="Filtra por unidad para acotar la consulta." />}
          {data.observedFaUserKey && <Alert type="info" showIcon message={`Clave de FA observada · ${data.observedFaUserKey}`}
            description="Confirma la clave antes de guardarla en el vínculo de asesor." />}
          {data.items.length ? <>
            <span>{data.items.length} {data.items.length === 1 ? 'registro encontrado' : 'registros encontrados'} · Consulta por {data.matchBy === 'key' ? 'clave de FA' : 'usuario de FA'}</span>
            <Table size="small" rowKey={row => JSON.stringify(row)} dataSource={data.items} columns={columns}
              pagination={{ pageSize: 10 }} scroll={{ x: 'max-content' }} />
          </> : <EmptyState title="Sin registros para esta consulta"
            description="La vista cubre los últimos siete días publicados. Una consulta vacía puede deberse a una carga pendiente de BI." />}
          <span className="muted small">Consulta · {data.requestId}</span>
        </Space>}
  </>;
}

const windowReasons = {
  consulta_truncada: 'OneLake limitó la respuesta. La consulta requiere revisión.',
  varias_coincidencias: 'Se encontraron varios registros dentro de la ventana. Revisa cuál corresponde al faltante.',
  hora_de_ingreso_sin_verificar: 'Hay registros cuya hora de ingreso carece de zona horaria verificable.',
  clave_de_fa_sin_verificar: 'Confirma la clave de FA para atribuir el registro al asesor.',
  codigo_de_registro_no_disponible: 'El resultado coincide con la ventana y carece de código de faltante.',
  cobertura_de_bi_sin_confirmar: 'La vista no confirma la cobertura de la ventana. El caso sigue pendiente.',
};
const required = { required: true, message: 'Completa este campo.' };
const codeRule = max => ({ pattern: new RegExp(`^\\s*[a-zA-Z0-9_-]{1,${max}}\\s*$`), message: 'Ingresa un código válido.' });
function ShortageWindow({ advisor }) {
  const [path, setPath] = useState(null);
  const request = useApi(path, { timeoutMs: 85000 });
  const data = request.dataPath === path ? request.data : null;
  const verify = ({ messageTime, offset, unit, branch, regionalProductCode }) => {
    const reportedAt = `${messageTime.length === 16 ? `${messageTime}:00` : messageTime}${offset}`;
    const query = new URLSearchParams({ reportedAt, unit: unit.trim(), branch: branch.trim(), regionalProductCode: regionalProductCode.trim() });
    const next = `/advisor-mappings/${encodeURIComponent(advisor.id)}/fap-shortage-window?${query}`;
    if (next === path) request.reload();
    else setPath(next);
  };
  return <>
    <p>Busca si el asesor registró en FA Procesos el producto que reportó como no manejado o agotado en Atom. La ventana comienza en el mensaje del asesor.</p>
    <Form name="fap-shortages-window" layout="vertical" initialValues={{ offset: advisor.country === 'HN' ? '-06:00' : undefined }} onFinish={verify}>
      <Space wrap align="start">
        <Form.Item name="messageTime" label="Fecha y hora del mensaje" rules={[required]}>
          <Input type="datetime-local" step={1} />
        </Form.Item>
        <Form.Item name="offset" label="Diferencia con UTC" rules={[required, { pattern: /^[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00)$/, message: 'Usa el formato -06:00 o +00:00.' }]}>
          <Input maxLength={6} placeholder="-06:00" />
        </Form.Item>
        <Form.Item name="unit" label="Unidad de negocio" rules={[required, codeRule(24)]}>
          <Input maxLength={24} placeholder="Ej. FA" />
        </Form.Item>
        <Form.Item name="branch" label="Sucursal" rules={[required, codeRule(24)]}>
          <Input maxLength={24} />
        </Form.Item>
        <Form.Item name="regionalProductCode" label="Código regional de producto" rules={[required, codeRule(40)]}>
          <Input maxLength={40} />
        </Form.Item>
        <Form.Item label=" ">
          <Button type="primary" htmlType="submit" loading={request.loading}>Verificar en OneLake</Button>
        </Form.Item>
      </Space>
    </Form>
    {path && (request.error ? <ErrorState error={request.error} retry={request.reload} />
      : request.loading || !data ? <LoadingState /> : <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Alert showIcon type={data.status === 'registrado' ? 'success' : 'warning'}
          message={data.status === 'registrado' ? 'Registro localizado dentro de las 48 horas' : 'Verificación pendiente'}
          description={data.status === 'registrado' ? 'Revisa la razón y la acción del registro junto con la evidencia de Atom.' : windowReasons[data.reason]} />
        <span className="muted small">Ventana UTC · {data.from} a {data.through}</span>
        {data.matches.length > 0 && <Table size="small" rowKey={row => JSON.stringify(row)} dataSource={data.matches} columns={columns}
          pagination={{ pageSize: 10 }} scroll={{ x: 'max-content' }} />}
        <span className="muted small">Consulta · {data.requestId}</span>
      </Space>)}
  </>;
}
