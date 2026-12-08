import { Alert, Button, Descriptions, Tag } from 'antd';
import OneLakeConsultations from './OneLakeConsultations';

export default function SubstitutionVerificationEvidence({ verification, clock, onShowMessage }) {
  return <section aria-label="Verificación de sustitutos declarados">
    <Alert showIcon type="info" message="Sustituto declarado en OneLake"
      description="Se consulta el catálogo actual del país. Esta relación no confirma existencias en sucursal. La marca propia corresponde al sustituto declarado." />
    {!verification && <p>La verificación se realiza al terminar la evaluación general. Actualiza la conversación para consultar el resultado.</p>}
    {verification?.cases.map((item, index) => <div className="substitution-verification-case" key={`${item.productName}:${index}`}>
      <b>{item.product?.name || item.productName}</b>{' '}
      <Tag color={item.value === null ? 'default' : item.value ? 'orange' : 'green'}>{item.value === null ? 'No evaluado' : item.value ? 'Criterio presente' : 'Criterio no presente'}</Tag>
      <p>{item.reason}</p>
      <Descriptions size="small" column={1}>
        <Descriptions.Item label="Producto solicitado">{item.product?.name || item.productName}</Descriptions.Item>
        {item.product?.localCode && <Descriptions.Item label="Código del producto">{item.product.localCode}</Descriptions.Item>}
        <Descriptions.Item label="Sustituto declarado">{item.product?.substituteName || (item.product?.substituteCode === '0' && item.product?.substituted === 'no' ? 'Sin sustituto declarado' : 'Sin confirmar')}</Descriptions.Item>
        {item.product?.substituteCode && item.product.substituteCode !== '0' && <Descriptions.Item label="Código del sustituto">{item.product.substituteCode}</Descriptions.Item>}
        <Descriptions.Item label="Clasificación del sustituto">{item.product?.substitutes?.length === 1 ? item.product.substitutes[0].ownBrand || 'Sin confirmar' : 'Sin confirmar'}</Descriptions.Item>
        <Descriptions.Item label="Oferta en la conversación">{item.offerStatus}</Descriptions.Item>
        {item.checkedAt && <Descriptions.Item label="Consultado">{clock.dateTime(item.checkedAt)}</Descriptions.Item>}
      </Descriptions>
      {[['Solicitud del cliente', item.requestEvidence], ['Oferta identificada por los modelos', item.offerEvidence]].map(([label, evidence]) => evidence?.length > 0 && <div key={label}>
        <b>{label}</b>{evidence.map(e => <div key={`${e.messageId}:${e.quote}`}><blockquote className="evidence-quote">{e.quote}</blockquote>
          <Button type="link" onClick={() => onShowMessage(e.messageId)}>Ver mensaje en la conversación</Button></div>)}
      </div>)}
      {item.requestId && <details><summary>Referencia de consulta</summary><small>{item.requestId}</small></details>}
    </div>)}
    <OneLakeConsultations consultations={verification?.consultations} clock={clock} onShowMessage={onShowMessage} />
  </section>;
}
