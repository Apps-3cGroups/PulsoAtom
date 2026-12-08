import { Alert, Button, Descriptions, Tag } from 'antd';

export default function BusinessHoursVerificationEvidence({ verification, clock, onShowMessage }) {
  if (!verification) return null;
  return <section aria-label="Verificación de horarios de sucursales">
    <h3>Horario de la sucursal</h3>
    <Alert showIcon type="info" message="Comparación con el horario general actual"
      description="Se usa el horario disponible al consultar. No acredita horarios históricos, por día de la semana ni feriados. Las horas ambiguas quedan pendientes de validación." />
    <p>{verification.reason}</p>
    {(verification.cases || []).map((item, index) => <div className="price-verification-case" key={`${item.messageId}:${item.lineIndex}:${index}`}>
      <div><b>{item.branch?.name || 'Sucursal sin identificar'}</b>{' '}
        <Tag color={item.status !== 'evaluado' ? 'default' : item.value ? 'orange' : 'green'}>
          {item.status !== 'evaluado' ? 'Pendiente de validación' : item.value ? 'Horario diferente' : 'Horario coincide'}
        </Tag></div>
      <p>{item.reason}</p>
      <Descriptions size="small" column={1}>
        {item.branch && <Descriptions.Item label="País / sucursal">{item.branch.country} / {item.branch.code}</Descriptions.Item>}
        <Descriptions.Item label="Apertura informada">{item.opening || item.openingLiteral || 'No mencionada'}</Descriptions.Item>
        <Descriptions.Item label="Cierre informado">{item.closing || item.closingLiteral || 'No mencionado'}</Descriptions.Item>
        <Descriptions.Item label="Apertura en la fuente">{item.branch?.rawOpening || 'No disponible'}</Descriptions.Item>
        <Descriptions.Item label="Cierre en la fuente">{item.branch?.rawClosing || 'No disponible'}</Descriptions.Item>
        <Descriptions.Item label="Fuente">Catálogo de sucursales · horario general actual</Descriptions.Item>
        {item.checkedAt && <Descriptions.Item label="Consultado">{clock.dateTime(item.checkedAt)}</Descriptions.Item>}
      </Descriptions>
      <blockquote className="evidence-quote">{item.quote}</blockquote>
      <Button type="link" onClick={() => onShowMessage(item.messageId)}>Ver mensaje del horario</Button>
      {item.requestId && <details><summary>Referencia de consulta</summary><small>{item.requestId}</small></details>}
    </div>)}
  </section>;
}
