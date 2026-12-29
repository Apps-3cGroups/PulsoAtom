import { fapStatusLabel } from '../services/fapVerification';
import { Button, Card, Tag } from 'antd';

export const shortageLabels = { no_manejado: 'Producto no manejado', agotado: 'Producto agotado' };
const statuses = { registrado: 'Registrado', omision_confirmada: 'Omisión confirmada', pendiente: 'Pendiente' };
const reasons = {
  evaluacion_de_otra_version: 'La evaluación corresponde a otra versión de la conversación.',
  fuera_de_retencion: 'El inicio de la ventana quedó fuera de la retención de OneLake.',
  clave_de_fa_sin_verificar: 'Falta verificar la clave de FA para la sucursal.',
  vinculo_de_fa_sin_verificar: 'El vínculo con el usuario de FA requiere actualizarse.',
  producto_o_sucursal_sin_verificar: 'Falta verificar el producto o la sucursal.',
  producto_o_unidad_sin_verificar: 'Falta verificar el código del producto o la unidad de negocio.',
  error_de_consulta: 'La consulta a OneLake falló.',
  consulta_sin_referencia: 'OneLake no devolvió una referencia de consulta.',
  consulta_truncada: 'La consulta devolvió resultados truncados.',
  mapeo_ambiguo: 'El alias figura con otra clave de FA en la ventana.',
  varias_coincidencias: 'Hay varios registros posibles para el caso.',
  hora_de_ingreso_sin_verificar: 'Falta una zona horaria verificable para la hora de ingreso.',
  codigo_de_registro_no_disponible: 'El registro carece de código de faltante.',
  sucursal_del_registro_sin_verificar: 'El registro carece de sucursal confirmada.',
  nombre_sin_coincidencia: 'La búsqueda por nombre no encontró registros para confirmar.',
  producto_contextual_por_revisar: 'Confirma el nombre o la presentación del producto antes de atribuir una omisión.',
  nombre_del_faltante_sin_identificar: 'Las evaluaciones guardadas no identifican un único producto para el mensaje.',
  coincidencia_automatica_por_revisar: 'Hay coincidencias en OneLake. Confirma el producto y el registro desde la conversación.',
  ventana_abierta: 'El plazo de 48 horas sigue abierto.',
  cobertura_de_bi_sin_confirmar: 'Falta confirmar que BI cubrió toda la ventana.',
  registro_coincide_con_varios_casos: 'El mismo registro coincide con varios casos.',
  unidad_del_pais_sin_configurar: 'Falta configurar el alcance de FA Procesos para este país.',
  datos_de_consulta_incompletos: 'La consulta tiene datos incompletos; requiere volver a verificar.',
  deteccion_sin_consenso: 'Los modelos no coinciden en el faltante; requiere revisión.',
};

export default function FapShortagePilotResults({ pilot, clock, onShowMessage, onValidate }) {
  if (!pilot?.cases?.length && !onValidate) return null;
  return <Card size="small" className="detail-alert" title="Verificación de faltantes en FA Procesos"
    extra={onValidate && <Button size="small" onClick={onValidate}>Validar faltante</Button>}>
    {pilot.flags.map(flag => <Tag color="error" key={flag.id}>{flag.name}</Tag>)}
    {pilot.cases.length > 0 && <ul>
      {pilot.cases.map(row => <li key={row.id}>
        <strong>{shortageLabels[row.type]} · {row.policyVersion === 2 && row.status === 'omision_confirmada' ? 'Sin registro al consultar' : row.status === 'pendiente' ? fapStatusLabel({ pendingCode: row.reason }, 'Pendiente') : statuses[row.status]}</strong>
        {row.productName && <span> · {row.productName}</span>}
        {row.productCode && <span> · Código {row.productCode}</span>}
        {row.branch && <span> · Sucursal {row.branch}</span>}
        {row.recordId && row.enteredAt && <span> · Registro {row.recordId} · {clock.dateTime(row.enteredAt)}</span>}
        {row.reason && <div className="muted">{reasons[row.reason] || 'La verificación requiere revisión.'}</div>}
        {row.origin === 'automatic' && <div className="muted small">Consulta automática · {clock.dateTime(row.checkedAt)}</div>}
        {row.status === 'pendiente' && row.matches?.length > 0 && <ul>
          {row.matches.map(match => <li key={JSON.stringify(match)}>
            {match.product} · Sucursal {match.branch} · Registro {match.recordId} · {clock.dateTime(match.enteredAt)}
          </li>)}
        </ul>}
        <div className="muted small">{row.policyVersion === 2 ? <>Verificación inmediata · {clock.dateTime(row.checkedAt)}</>
          : <>Plazo histórico · {clock.dateTime(row.deadline)}</>}{row.requestId && <> · Consulta {row.requestId}</>}</div>
        <Button type="link" size="small" onClick={() => onShowMessage(row.messageId)}>Ver mensaje de Atom</Button>
      </li>)}
    </ul>}
  </Card>;
}
