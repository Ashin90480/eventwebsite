import { Plus, Trash2 } from 'lucide-react';
import { Button, Field, Input, Select } from './ui.jsx';

export function validateRegistrationQuestions(fields) {
  const errors = {};
  fields.forEach((field, index) => {
    if (!field.label.trim()) errors[`field${index}`] = 'Question is required';
    else if (field.type === 'select' && field.options.split(',').map((option) => option.trim()).filter(Boolean).length < 2) {
      errors[`field${index}`] = 'Add at least two options, separated by commas';
    }
  });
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
          <Button size="sm" variant="secondary" icon={Plus} onClick={() => setFields((current) => [...current, { key: '', label: '', type: 'text', required: false, options: '' }])}>
            Add question
          </Button>
        )}
      </div>
      {fields.length === 0 && <p className="text-xs text-slate-500">Add required short-answer questions labelled Name and Email (or Email ID) to enable registration.</p>}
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
          {field.type === 'select' && (
            <Field label="Answer options" className="mt-3" hint="Separate options with commas">
              <Input value={field.options} onChange={(e) => setField(index, { options: e.target.value })} placeholder="Vegetarian, Vegan, No preference" />
            </Field>
          )}
          <div className="mt-3 flex items-center justify-between">
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <input type="checkbox" checked={field.required} onChange={(e) => setField(index, { required: e.target.checked })} className="size-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500" />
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
