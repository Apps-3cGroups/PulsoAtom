import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Space, Typography } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { api } from '../services/api';
import { downloadBlob } from '../services/tdFileHelpers';

const endpoint = '/conversations/exports';
const inProgress = job => job && ['queued', 'reading', 'writing'].includes(job.status);
export default function ConversationExport({ query, search, total, disabled }) {
  const [job, setJob] = useState(null), [error, setError] = useState(null), [busy, setBusy] = useState(false), [downloaded, setDownloaded] = useState(false);
  const controller = useRef(null), current = useRef(null), timer = useRef(null), mounted = useRef(true);
  const dispose = () => { clearTimeout(timer.current); controller.current?.abort(); };
  useEffect(() => { mounted.current = true; return () => {
    mounted.current = false; dispose();
    if (current.current && inProgress(current.current)) void api(`${endpoint}/${current.current.id}`, { method: 'DELETE', body: {} }).catch(() => {});
  }; }, []);
  const save = async (ready, signal) => {
    const blob = await api(`${endpoint}/${ready.id}/file`, { signal, responseType: 'xlsx' });
    if (!mounted.current || signal.aborted) return;
    const result = downloadBlob(blob, ready.filename);
    if (!result.success) throw new Error(result.message);
    setDownloaded(true);
  };
  const poll = async (id, signal) => {
    try {
      const result = await api(`${endpoint}/${id}`, { signal });
      if (!mounted.current || signal.aborted) return;
      current.current = result.export; setJob(result.export);
      if (result.export.status === 'ready') await save(result.export, signal);
      else if (result.export.status === 'failed') setError(result.export.error?.message || 'No se pudo preparar el Excel.');
      else if (inProgress(result.export)) timer.current = setTimeout(() => void poll(id, signal), 1000);
    } catch (failure) { if (mounted.current && !signal.aborted) setError(failure.message); }
  };
  const start = async () => {
    dispose(); const request = new AbortController(); controller.current = request;
    setError(null); setDownloaded(false); setBusy(true); setJob(null); current.current = null;
    const { page, pageSize, ...filters } = query;
    try {
      const result = await api(endpoint, { method: 'POST', body: { query: filters, search }, signal: request.signal });
      if (!mounted.current || request.signal.aborted) return;
      current.current = result.export; setJob(result.export);
      void poll(result.export.id, request.signal);
    } catch (failure) { if (mounted.current && !request.signal.aborted) setError(failure.message); }
    finally { if (mounted.current) setBusy(false); }
  };
  const cancel = async () => {
    dispose(); setBusy(true);
    try { const result = await api(`${endpoint}/${current.current.id}`, { method: 'DELETE', body: {} }); current.current = result.export; if (mounted.current) setJob(result.export); }
    catch (failure) { if (mounted.current) setError(failure.message); }
    finally { if (mounted.current) setBusy(false); }
  };
  const retryDownload = async () => {
    dispose(); const request = new AbortController(); controller.current = request; setError(null); setBusy(true);
    try { await save(job, request.signal); }
    catch (failure) { if (mounted.current && !request.signal.aborted) setError(failure.message); }
    finally { if (mounted.current) setBusy(false); }
  };
  const retryPoll = () => {
    dispose(); const request = new AbortController(); controller.current = request;
    setError(null); void poll(job.id, request.signal);
  };
  const preparing = inProgress(job);
  const progress = job?.status === 'queued' ? 'En espera para preparar el Excel…' : job?.status === 'reading' ? 'Seleccionando conversaciones con los filtros elegidos…'
    : `Preparando Excel: ${job?.processed || 0} de ${job?.total || 0} conversaciones.`;
  return <section className="conversation-export" aria-label="Exportar conversaciones">
    <Space wrap>
      <Button icon={<DownloadOutlined />} onClick={start} loading={busy || preparing} disabled={disabled || !total || busy || preparing}>Exportar a Excel</Button>
      <Typography.Text type="secondary">De las {total || 0} conversaciones filtradas de todas las páginas, exporta solo flags detectados y vigentes: críticos, menores y positivos.</Typography.Text>
      {preparing && <Button onClick={cancel} disabled={busy}>Cancelar exportación</Button>}
      {job?.status === 'ready' && <Button onClick={retryDownload} disabled={busy}>Descargar de nuevo</Button>}
    </Space>
    <p>Una sola hoja: una fila por flag levantado, con los datos de su conversación. Las conversaciones sin flags levantados se excluyen. Para tablas dinámicas, cuenta los códigos de flag y usa el recuento distinto de ID conversación.</p>
    {preparing && <p role="status">{progress} La descarga usa los filtros seleccionados al iniciarla.</p>}
    {downloaded && <p role="status">Excel preparado: {job?.total} conversaciones con flags y {job?.flags} flags levantados. La descarga se inició en tu navegador.</p>}
    {job?.status === 'cancelled' && <p role="status">Exportación cancelada.</p>}
    {error && <Alert showIcon type={job?.error?.code === 'EMPTY_EXPORT' ? 'info' : 'error'} message={error} action={preparing && <Button onClick={retryPoll}>Reintentar consulta</Button>} />}
  </section>;
}
