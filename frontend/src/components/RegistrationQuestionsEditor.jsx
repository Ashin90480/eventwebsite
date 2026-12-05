import { Plus, Trash2 } from 'lucide-react';
import { Button, Field, Input, Select } from './ui.jsx';

export function validateRegistrationQuestions(fields, { requireIdentity = false } = {}) {
  const errors = {};
  const mapped = new Map();
  fields.forEach((field, index) => {
    if (!field.label.trim()) errors[`field${index}`] = 'Question is required';
    else if (field.type === 'select' && field.options.split(',').map((option) => option.trim()).filter(Boolean).length < 2) {
      errors[`field${index}`] = 'Add at least two options, separated by commas';
    }
    if (field.mapsTo) {
      if (mapped.has(field.mapsTo)) errors[`field${index}`] = `Another question is already mapped to ${field.mapsTo}.`;
      else mapped.set(field.mapsTo, field);
      if (['name', 'email'].includes(field.mapsTo) && (field.type !== 'text' || !field.required)) {
        errors[`field${index}`] = `${field.mapsTo === 'name' ? 'Name' : 'Email'} must be a required short answer.`;
      }
    }
  });
  const hasMappings = fields.some((field) => field.mapsTo);
  if ((requireIdentity || hasMappings) && (!mapped.has('name') || !mapped.has('email'))) {
    errors.identity = 'Add one required short-answer question mapped to Name and one mapped to Email.';
  }
  return errors;
}

export function buildRegistrationQuestions(fields) {
  const taken = new Set(fields.filter((field) => field.key).map((field) => field.key));
  const slugKey = (label) => {
    let base = String(label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (!/^[a-z]/.test(base)) base = `f_${base}`;
    base = base.slice(0, 26) || 'field';
    let key = base;
    let i = 2;
    while (taken.has(key)) key = `${base}_${i++}`;
    taken.add(key);
    return key;
  };

  return fields.map((field) => ({
    key: field.key || slugKey(field.label),
    label: field.label.trim(),
    type: field.type,
    required: Boolean(field.required),
    options: field.type === 'select' ? field.options.split(',').map((option) => option.trim()).filter(Boolean) : [],
    ...(field.mapsTo ? { mapsTo: field.mapsTo } : {}),
  }));
}

export default function RegistrationQuestionsEditor({ fields, setFields, errors = {} }) {
  const setField = (index, patch) => setFields((current) => current.map((field, i) => (i === index ? { ...field, ...patch } : field)));

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium text-slate-700">Questions ({fields.length}/10)</p>
        {fields.length < 10 && (
          <Button size="sm" variant="secondary" icon={Plus} onClick={() => setFields((current) => [...current, { key: '', label: '', type: 'text', required: false, options: '', mapsTo: '' }])}>
            Add question
          </Button>
        )}
      </div>
      {errors.identity && <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">{errors.identity}</p>}
      {fields.length === 0 && <p className="text-xs text-slate-500">Add questions mapped to Name and Email to replace the standard registration fields for this event.</p>}
      {fields.map((field, index) => (
        <div key={index} className="rounded-lg border border-slate-200 bg-white p-3">
          <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
            <Field label={`Question ${index + 1}`} error={errors[`field${index}`]}>
              <Input value={field.label} onChange={(e) => setField(index, { label: e.target.value })} maxLength={100} invalid={!!errors[`field${index}`]} placeholder="e.g. Dietary requirements" />
            </Field>
            <Field label="Answer type">
              <Select value={field.type} onChange={(e) => setField(index, { type: e.target.value })}>
                <option value="text">Short answer</option>
                <option value="textarea">Paragraph</option>
                <option value="select">Dropdown</option>
                <option value="checkbox">Checkbox</option>
              </Select>
            </Field>
          </div>
          <Field label="Save answer as participant data" className="mt-3" hint="Map Name and Email to keep participant records and ticket delivery working.">
            <Select
              value={field.mapsTo || ''}
              onChange={(e) => {
                const mapsTo = e.target.value;
                setField(index, {
                  mapsTo,
                  ...(mapsTo === 'name' || mapsTo === 'email' ? { type: 'text', required: true } : {}),
                });
              }}
            >
              <option value="">Custom answer only</option>
              <option value="name">Participant name</option>
              <option value="email">Email address</option>
              <option value="phone">Phone</option>
              <option value="rollNo">Roll / registration no.</option>
              <option value="department">Department</option>
              <option value="academicYear">Year</option>
            </Select>
          </Field>
          {field.type === 'select' && (
            <Field label="Answer options" className="mt-3" hint="Separate options with commas">
              <Input value={field.options} onChange={(e) => setField(index, { options: e.target.value })} placeholder="Vegetarian, Vegan, No preference" />
            </Field>
          )}
          <div className="mt-3 flex items-center justify-between">
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <input type="checkbox" checked={field.required} disabled={['name', 'email'].includes(field.mapsTo)} onChange={(e) => setField(index, { required: e.target.checked })} className="size-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500" />
              Required
            </label>
            <Button size="sm" variant="dangerSoft" icon={Trash2} onClick={() => setFields((current) => current.filter((_, i) => i !== index))}>
              Remove
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}
