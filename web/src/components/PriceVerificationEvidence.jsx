import { Alert, Button, Descriptions, Tag } from 'antd';
import { formatPriceCents } from '../services/priceEvidence';
import OneLakeConsultations from './OneLakeConsultations';
import BusinessHoursVerificationEvidence from './BusinessHoursVerificationEvidence';

export default function PriceVerificationEvidence({ verification, clock, onShowMessage }) {
  if (!verification) return <Alert showIcon type="info" message="Comparación contra precio actual de OneLake"
    description="La verificación se realiza automáticamente después de la evaluación general. El resultado aparecerá al actualizar la conversación." />;
  const showPrices = !verification.businessHours || verification.cases?.length > 0;
  return <section aria-label={verification.businessHours ? 'Verificación de precios y horarios' : 'Verificación del precio actual'}>
    {showPrices && <Alert showIcon type="info" message="Comparación contra precio actual de OneLake"
      description={<>Se usa el precio disponible al consultar, que puede ser distinto del vigente cuando ocurrió la conversación.
        {' '}Tolerancia: {formatPriceCents(verification.toleranceCents, verification.currency)}.</>} />}
    {(verification.cases || []).map((item, index) => <div className="price-verification-case" key={`${item.messageId}:${index}`}>
      <div><b>{item.product?.name || item.productName || 'Producto sin identificar'}</b>{' '}
        <Tag color={item.status !== 'evaluado' ? 'default' : item.value ? 'orange' : 'green'}>
          {item.status !== 'evaluado' ? 'No evaluado' : item.value ? 'Diferencia detectada' : 'Dentro de tolerancia'}
        </Tag></div>
      <p>{item.reason}</p>
      <Descriptions size="small" column={1}>
        <Descriptions.Item label="Precio informado">{formatPriceCents(item.quotedCents, item.currency)}</Descriptions.Item>
        <Descriptions.Item label="Precio actual de OneLake">{formatPriceCents(item.catalogCents, verification.currency)}</Descriptions.Item>
        <Descriptions.Item label="Diferencia">{formatPriceCents(item.differenceCents, verification.currency)}</Descriptions.Item>
        {item.product?.presentation && <Descriptions.Item label="Presentación">{item.product.presentation}</Descriptions.Item>}
        {item.product?.code && <Descriptions.Item label="Código de producto">{item.product.code}</Descriptions.Item>}
        {item.checkedAt && <Descriptions.Item label="Consultado">{clock.dateTime(item.checkedAt)}</Descriptions.Item>}
      </Descriptions>
      <blockquote className="evidence-quote">{item.quote}</blockquote>
      <Button type="link" onClick={() => onShowMessage(item.messageId)}>Ver mensaje en la conversación</Button>
      {item.requestId && <details><summary>Referencia de consulta</summary><small>{item.requestId}</small></details>}
    </div>)}
    <BusinessHoursVerificationEvidence verification={verification.businessHours} clock={clock} onShowMessage={onShowMessage} />
    <OneLakeConsultations consultations={verification.consultations} clock={clock} onShowMessage={onShowMessage} />
  </section>;
}
