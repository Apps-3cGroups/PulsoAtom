import { Alert, Button, Descriptions, Tag } from 'antd';
import OneLakeConsultations from './OneLakeConsultations';

export default function ProductConfusionEvidence({ verification, clock, onShowMessage }) {
  return <section aria-label="Comparación de productos">
    <Alert showIcon type="info" message="Producto solicitado y producto respondido"
      description="Se compara la identidad en el catálogo actual del país. Una alternativa ofrecida explícitamente no se considera confusión. Los datos ambiguos quedan pendientes." />
    {!verification && <p>La verificación se realiza después de completar la evaluación general.</p>}
    {verification?.checkedAt && <p className="muted">Consultado: {clock.dateTime(verification.checkedAt)}</p>}
    {(verification?.cases || []).map((item, index) => <div className="substitution-verification-case" key={index}>
      <Tag color={item.value === null ? 'default' : item.value ? 'orange' : 'green'}>
        {item.value === null ? 'Pendiente de verificar' : item.value ? 'Confusión confirmada' : 'Sin confusión confirmada'}
      </Tag><p>{item.reason}</p>
      {[["Solicitado por el cliente", item.requested, item.pair?.requested_product], ["Respondido por el asistente", item.responded, item.pair?.responded_product]].map(([label, product, mention]) => <div key={label}>
        <b>{label}</b>
        <Descriptions size="small" column={1}>
          <Descriptions.Item label="Mención en la conversación">{mention || 'Sin identificar'}</Descriptions.Item>
          <Descriptions.Item label="Producto en OneLake">{product?.name || 'Sin identificación única'}</Descriptions.Item>
          {product && <>
            <Descriptions.Item label="Código del producto">{product.localCode} · Regional: {product.code}</Descriptions.Item>
            <Descriptions.Item label="Principio activo">{product.ingredient || 'Sin dato'}</Descriptions.Item>
            <Descriptions.Item label="Concentración">{product.concentration || 'Sin dato'}</Descriptions.Item>
            <Descriptions.Item label="Presentación">{product.presentation || product.publicPresentation || 'Sin dato'}</Descriptions.Item>
          </>}
        </Descriptions>
      </div>)}
      {(item.differences || []).length > 0 && <div><b>Diferencias encontradas</b><ul>{item.differences.map(d => <li key={d.field}>{d.label}: {d.requested} → {d.responded}</li>)}</ul></div>}
      {(item.evidence || []).map(e => <div key={e.messageId}>
        <blockquote className="evidence-quote">{e.quote}</blockquote>
        <Button type="link" onClick={() => onShowMessage(e.messageId)}>Ver mensaje en la conversación</Button>
      </div>)}
      {(item.requestIds || []).length > 0 && <details><summary>Referencias de consulta</summary>{item.requestIds.map(id => <p key={id}><small>{id}</small></p>)}</details>}
    </div>)}
    <OneLakeConsultations consultations={verification?.consultations} clock={clock} onShowMessage={onShowMessage} />
  </section>;
}
