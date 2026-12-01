import { useState } from 'react';
import { Alert, Button, Form, Input, Modal, Space, Table } from 'antd';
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
  return <Modal open width={900} title={`Faltantes en FA Procesos · ${advisor.faUsername}`}
    onCancel={onClose} footer={<Button onClick={onClose}>Cerrar</Button>}>
    <Form layout="vertical" initialValues={{ date: lastDay }} onFinish={consult}>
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
  </Modal>;
}
