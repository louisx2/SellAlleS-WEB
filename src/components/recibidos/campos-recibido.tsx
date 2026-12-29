'use client';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { TextosDeRecibido, TradeInType } from '@/lib/parte-de-pago';

/** Radix no acepta un valor vacío en el selector. */
export const GENERAL = 'general';

export const TEXTOS_VACIOS: TextosDeRecibido = { name: '', identifier: '', condition: '', value: '', notes: '', data: {} };

/** Los campos de un artículo recibido: los usan el cobro y «Editar» en Recibidos. */
export function CamposDeRecibido({ textos, onChange, tipoId, onTipoChange, tipos, conValor }: {
  textos: TextosDeRecibido;
  onChange: (t: TextosDeRecibido) => void;
  tipoId: string;
  onTipoChange: (id: string) => void;
  tipos: TradeInType[];
  /** El valor acordado solo se escribe al recibir: después de la venta no cambia. */
  conValor: boolean;
}) {
  const tipo = tipos.find((t) => t.id === tipoId);
  const visibles = tipos.filter((t) => t.isActive || t.id === tipoId);
  const campo = (id: 'name' | 'identifier' | 'condition' | 'value', label: string, props: React.ComponentProps<typeof Input> = {}) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`rec-${id}`}>{label}</Label>
      <Input id={`rec-${id}`} value={textos[id]} onChange={(e) => onChange({ ...textos, [id]: e.target.value })} {...props} />
    </div>
  );

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {visibles.length > 0 && (
        <div className="grid gap-1.5 sm:col-span-2">
          <Label htmlFor="rec-tipo">Tipo de artículo</Label>
          <Select value={tipoId} onValueChange={onTipoChange}>
            <SelectTrigger id="rec-tipo"><SelectValue /></SelectTrigger>
            <SelectContent>
              {visibles.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
              <SelectItem value={GENERAL}>General</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
      <div className="sm:col-span-2">{campo('name', 'Descripción', { placeholder: 'Ej: iPhone 11 usado' })}</div>
      {campo('identifier', tipo?.identifierLabel ?? 'Serie')}
      {campo('condition', 'Estado', { placeholder: 'Ej: Usado, pantalla rayada' })}
      {(tipo?.extraFields ?? []).map((f) => (
        <div key={f.key} className="grid gap-1.5">
          <Label htmlFor={`rec-extra-${f.key}`}>{f.label}</Label>
          <Input
            id={`rec-extra-${f.key}`} inputMode={f.type === 'number' ? 'decimal' : undefined}
            value={textos.data[f.key] ?? ''}
            onChange={(e) => onChange({ ...textos, data: { ...textos.data, [f.key]: e.target.value } })}
          />
        </div>
      ))}
      {conValor && campo('value', 'Valor acordado (RD$)', { inputMode: 'decimal', placeholder: '0.00' })}
      <div className="grid gap-1.5 sm:col-span-2">
        <Label htmlFor="rec-notes">Notas</Label>
        <Textarea id="rec-notes" rows={2} value={textos.notes} onChange={(e) => onChange({ ...textos, notes: e.target.value })} />
      </div>
    </div>
  );
}
