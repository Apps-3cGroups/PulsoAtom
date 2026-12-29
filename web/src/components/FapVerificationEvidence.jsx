import { Alert, Button, Descriptions, Tag } from 'antd';
import { fapStatusLabel, fapSimilarityLabel } from '../services/fapVerification';
import OneLakeConsultations from './OneLakeConsultations';

export default function FapVerificationEvidence({ result, clock, onShowMessage, onValidate }) {
  if (!result) return null;
  const cases = result.verification?.cases || [];
  return <section aria-label="Registro del faltante de esta conversación">
    <Alert showIcon type={result.status !== 'evaluado' ? 'info' : result.value === 1 ? 'warning' : 'success'}
      message={fapStatusLabel(result)} description={result.reason} />
    <p className="muted">La verificación automática parte del faltante detectado en esta conversación al terminar su evaluación. El resultado corresponde a los datos disponibles al consultar.</p>
    {cases.map(item => <div className="fap-verification-case" key={item.id}>
      <Tag color={item.status === 'registrado' ? 'green' : item.status === 'omision_confirmada' ? 'orange' : 'default'}>
        {item.status === 'registrado' ? 'Sí registrado en FA Procesos' : item.status === 'omision_confirmada' ? 'Sin registro al consultar' : fapStatusLabel(item, 'Pendiente de verificar')}
      </Tag>
      <p>{item.reason}</p>
      <Descriptions size="small" column={1}>
        <Descriptions.Item label="Producto">{item.productName || 'Pendiente de identificar'}</Descriptions.Item>
        {item.productLookup && item.productLookup !== item.productName && <Descriptions.Item label="Nombre consultado">{item.productLookup}</Descriptions.Item>}
        {item.matching?.similarity && <Descriptions.Item label="Cómo se validó">{item.matching.method === 'manual_selection'
          ? 'Registro seleccionado en la revisión manual.' : fapSimilarityLabel(item.matching.similarity)}</Descriptions.Item>}
        {item.productCode && <Descriptions.Item label="Código del producto">{item.productCode}</Descriptions.Item>}
        {item.recordId && <Descriptions.Item label="Registro en FA Procesos">{item.recordId}</Descriptions.Item>}
        {item.faUsername && <Descriptions.Item label="Usuario de FA Procesos">{item.faUsername}</Descriptions.Item>}
        {item.branch && <Descriptions.Item label="Sucursal">{item.branch}</Descriptions.Item>}
        {item.enteredAt && <Descriptions.Item label="Fecha de registro">{clock.dateTime(item.enteredAt)}</Descriptions.Item>}
        <Descriptions.Item label="Faltante informado">{clock.dateTime(item.reportedAt)}</Descriptions.Item>
        {item.checkedAt && <Descriptions.Item label={item.status === 'pendiente' ? 'Último intento' : 'Verificado'}>{clock.dateTime(item.checkedAt)}{item.origin === 'automatic' ? ' · Automáticamente' : item.origin === 'manual' ? ' · Validación manual' : ''}</Descriptions.Item>}
      </Descriptions>
      <blockquote className="evidence-quote">{item.quote}</blockquote>
      <Button type="link" onClick={() => onShowMessage(item.messageId)}>Ver mensaje que originó la verificación</Button>
      {item.requestId && <details><summary>Referencia de consulta</summary><small>{item.requestId}</small></details>}
    </div>)}
    <OneLakeConsultations consultations={result.verification?.consultations} clock={clock} onShowMessage={onShowMessage} />
    {onValidate && <Button onClick={onValidate}>Revisar verificación de este faltante</Button>}
  </section>;
}
