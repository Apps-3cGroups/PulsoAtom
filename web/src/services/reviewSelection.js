// The server owns membership. URLs carry only the selection identifier, never IDs.
export function reviewSelectionId(params) {
  const value = params.get('reviewSelection');
  return value && value !== 'all' ? value : undefined;
}

export function selectedReview(params, selection) {
  return selection?.id && reviewSelectionId(params) === selection.id ? selection : null;
}

export function reviewSelectionSourceNote(selection) {
  return selection?.timeCorrectionCount > 0
    ? `${selection.timeCorrectionCount} conversaciones se evaluaron antes de la corrección de horas; conservan sus resultados originales.`
    : 'La fuente puede haberse actualizado desde la evaluación guardada.';
}
