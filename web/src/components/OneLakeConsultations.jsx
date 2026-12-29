import { Button, Descriptions, Tag } from 'antd';
import { formatPriceCents } from '../services/priceEvidence';
import { fapSimilarityLabel } from '../services/fapVerification';

const sources = { 'onelake-product': 'Identidad del producto en el catálogo', fap: 'Faltantes de FA Procesos', 'onelake-price': 'Precio actual del catálogo', 'onelake-substitution': 'Sustitutos declarados del catálogo', 'branch-hours': 'Horarios de tblSucursales' };
const origins = { automatic: 'Automática', manual: 'Validación manual', manual_search: 'Búsqueda manual' };
export default function OneLakeConsultations({ consultations = [], clock, onShowMessage }) {
  if (!consultations.length) return null;
  const label = consultations.some(q => q.integration === 'branch-hours') ? 'Consultas de referencia' : 'Consultas a OneLake';
  return <section aria-label={`${label} de este flag`} className="onelake-consultations">
    <h3>{label} ({consultations.length})</h3>
    <p className="muted">Cada intento conserva lo consultado y su respuesta. Las coincidencias de una búsqueda requieren la validación indicada en el resultado del flag.</p>
    {[...consultations].reverse().map(query => <details key={query.id} className="onelake-consultation">
      <summary>{clock.dateTime(query.startedAt)} · {query.scope.productName || query.scope.regionalProductCode || query.scope.branch || 'Producto'} · {query.status === 'completed' ? 'Respuesta recibida' : query.status === 'error' ? 'Consulta fallida' : 'Sin respuesta final guardada'}</summary>
      <Descriptions size="small" column={1}>
        <Descriptions.Item label="Fuente">{sources[query.integration]}</Descriptions.Item>
        <Descriptions.Item label="Origen">{origins[query.origin] || 'Consulta guardada'}</Descriptions.Item>
        <Descriptions.Item label="País / unidad">{query.scope.country} / {query.scope.unit}</Descriptions.Item>
        {query.integration !== 'branch-hours' && <Descriptions.Item label="Producto consultado">{query.scope.productName || query.scope.regionalProductCode}</Descriptions.Item>}
        {query.scope.faUsername && <Descriptions.Item label="Usuario consultado">{query.scope.faUsername}</Descriptions.Item>}
        {query.scope.branch && <Descriptions.Item label="Sucursal consultada">{query.scope.branch}</Descriptions.Item>}
        {query.scope.reportedAt && <Descriptions.Item label="Periodo consultado">{clock.dateTime(query.scope.reportedAt)} — {clock.dateTime(query.scope.checkedAt)}</Descriptions.Item>}
        {query.finishedAt && <Descriptions.Item label="Finalizada">{clock.dateTime(query.finishedAt)}</Descriptions.Item>}
        <Descriptions.Item label="Referencia">{query.requestId || 'La fuente no devolvió una referencia'}</Descriptions.Item>
      </Descriptions>
      {query.status === 'error' && <p>La consulta falló; este intento no confirma cumplimiento ni incumplimiento. {query.errorCode}</p>}
      {query.response && <>
        <Tag color={query.response.complete ? 'green' : 'orange'}>{query.response.complete ? 'Respuesta completa' : query.response.truncated ? 'Respuesta truncada' : 'Respuesta incompleta'}</Tag>
        <p>{query.response.count === 0 ? 'Sin coincidencias en esta consulta.' : `${query.response.count ?? 'Sin confirmar'} coincidencias devueltas.`}</p>
        {query.integration === 'fap' && Number.isInteger(query.response.scannedCount) && <p>Registros de FA Procesos revisados: {query.response.scannedCount}.
          {query.response.unidentifiedCount > 0 && ` ${query.response.unidentifiedCount} sin nombre de producto identificable; la verificación sigue pendiente.`}</p>}
        {(query.response.items || []).map((item, index) => <div key={index} className="onelake-response-item">
          <b>{item.product || item.name || 'Producto sin descripción'}</b>
          <Descriptions size="small" column={1}>
            {query.integration === 'fap' && item.similarity && <Descriptions.Item label="Comparación del producto">{fapSimilarityLabel(item.similarity)}</Descriptions.Item>}
            {(item.regionalProductCode || item.code) && <Descriptions.Item label="Código">{item.regionalProductCode || item.code}</Descriptions.Item>}
            {item.recordId && <Descriptions.Item label="Registro encontrado">{item.recordId}</Descriptions.Item>}
            {item.branch && <Descriptions.Item label="Sucursal">{item.branch}</Descriptions.Item>}
            {item.enteredAt && <Descriptions.Item label="Fecha de registro">{clock.dateTime(item.enteredAt)}</Descriptions.Item>}
            {query.integration === 'branch-hours' && <>
              <Descriptions.Item label="Apertura en la fuente">{item.rawOpening || 'No disponible'}</Descriptions.Item>
              <Descriptions.Item label="Cierre en la fuente">{item.rawClosing || 'No disponible'}</Descriptions.Item>
              <Descriptions.Item label="Calidad del horario">{item.comparable ? 'Horario general comparable' : item.explanation || 'Pendiente de validación'}</Descriptions.Item>
            </>}
            {query.integration === 'onelake-product' && <><Descriptions.Item label="Principio activo">{item.ingredient || 'Sin dato'}</Descriptions.Item><Descriptions.Item label="Concentración">{item.concentration || 'Sin dato'}</Descriptions.Item></>}
            {query.integration === 'onelake-price' && <Descriptions.Item label="Precio del catálogo antes de ajustes">{formatPriceCents(item.priceCents, query.response.currency || query.currency)}</Descriptions.Item>}
            {query.integration === 'onelake-substitution' && <Descriptions.Item label="Sustituto declarado">{item.substituteName || (item.substituteCode === '0' ? 'Sin sustituto declarado' : 'Sin confirmar')}{item.substituteCode && item.substituteCode !== '0' ? ` · Código ${item.substituteCode}` : ''}</Descriptions.Item>}
            {(item.substitutes || []).map((target, i) => <Descriptions.Item key={i} label="Destino / marca">{target.name} · {target.ownBrand || 'Marca sin confirmar'}</Descriptions.Item>)}
          </Descriptions>
        </div>)}
        {query.integration === 'fap' && query.response.rejected?.length > 0 && <details>
          <summary>Registros descartados por concentración o presentación ({query.response.rejected.length})</summary>
          {query.response.rejected.map((item, index) => <p key={index}>{item.product} · Registro {item.recordId || 'sin referencia'} · {fapSimilarityLabel(item.similarity)}</p>)}
        </details>}
      </>}
      {query.messageId && query.quote && <><blockquote className="evidence-quote">{query.quote}</blockquote>
        <Button type="link" onClick={() => onShowMessage(query.messageId)}>Ver mensaje de origen de la consulta</Button></>}
    </details>)}
  </section>;
}
