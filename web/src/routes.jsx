import { lazy, Suspense } from 'react';
import { Route, Routes, useNavigate, Navigate } from 'react-router-dom';
import { Button } from 'antd';
import { usePortal } from './hooks';
import { LoadingState } from './components/common';

const Active = lazy(() => import('./pages/Active'));
const Summary = lazy(() => import('./pages/Summary'));
const Conversations = lazy(() => import('./pages/Conversations'));
const Conversation = lazy(() => import('./pages/Conversation'));
const Catalog = lazy(() => import('./pages/Catalog'));
const EvaluationConfiguration = lazy(() => import('./pages/EvaluationConfiguration'));
const Evaluations = lazy(() => import('./pages/Evaluations'));
const Comparison = lazy(() => import('./pages/Comparison'));
const ModelDashboard = lazy(() => import('./pages/ModelDashboard'));
const Validation = lazy(() => import('./pages/Validation'));
const Access = lazy(() => import('./pages/Access'));
const AdvisorMappings = lazy(() => import('./pages/AdvisorMappings'));

export default function PortalRoutes() {
  const navigate = useNavigate();
  const { user } = usePortal();
  const adminOnly = element => user.role === 'admin' ? element : <Navigate to="/" replace />;
  return <Suspense fallback={<LoadingState />}>
    <Routes>
      <Route path="/" element={<Summary />} />
      <Route path="/activas" element={<Active />} />
      <Route path="/historico" element={<Conversations />} />
      <Route path="/busqueda" element={<Conversations search />} />
      <Route path="/conversacion" element={<Navigate to="/historico" replace />} />
      <Route path="/conversacion/:id" element={<Conversation />} />
      <Route path="/comparacion" element={adminOnly(<Comparison />)} />
      <Route path="/modelos" element={adminOnly(<ModelDashboard />)} />
      <Route path="/comparacion/:sampleId/validar/:conversationId" element={<Validation />} />
      <Route path="/catalogo" element={<Catalog />} />
      <Route path="/configuracion/evaluaciones" element={adminOnly(<EvaluationConfiguration />)} />
      <Route path="/evaluaciones" element={adminOnly(<Evaluations />)} />
      <Route path="/accesos" element={<Access />} />
      <Route path="/asesores" element={adminOnly(<AdvisorMappings />)} />
      <Route path="*" element={<div className="not-found">
        <h1>Esta página no existe</h1>
        <p>Vuelve al resumen para continuar.</p>
        <Button type="primary" onClick={() => navigate({ pathname: '/' })}>Ir al resumen</Button>
      </div>} />
    </Routes>
  </Suspense>;
}
