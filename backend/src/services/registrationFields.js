const NAME_LABELS = new Set([
  'name',
  'full name',
  'participant name',
  'student name',
  'attendee name',
  'applicant name',
  'candidate name',
  'name of participant',
  'name of student',
  'name of attendee',
]);

const EMAIL_LABELS = new Set([
  'email',
  'email id',
  'email address',
  'contact email',
  'ticket email',
  'where should we send your ticket',
]);

function normalizeLabel(label) {
  return String(label || '')
    .toLowerCase()
    .replace(/\be[\s-]?mail\b/g, 'email')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function registrationFieldTarget(field) {
  if (field.mapsTo) return field.mapsTo;

  let label = normalizeLabel(field.label);
  label = label
    .replace(/^(?:please )?(?:enter|provide|type|write|fill in) (?:your )?/, '')
    .replace(/^what is your /, '')
    .replace(/^your /, '');

  if (NAME_LABELS.has(label)) return 'name';
  if (EMAIL_LABELS.has(label)) return 'email';
  return undefined;
}
