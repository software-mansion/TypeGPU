import { ArrowLeft } from 'lucide-react';
import { Fragment } from 'react';
import type { TraceStruct, TypeToken } from './types.ts';

/** A type in WGSL syntax, where struct names open that struct's details. */
export function TypeView({
  tokens,
  structs,
  onOpenStruct,
}: {
  tokens: TypeToken[] | undefined;
  structs: readonly TraceStruct[];
  onOpenStruct: (id: number) => void;
}) {
  if (!tokens?.length) return <span className="muted">unknown</span>;
  return (
    <>
      {tokens.map((token, index) =>
        typeof token === 'string' ? (
          <Fragment key={index}>{token}</Fragment>
        ) : (
          <button
            key={index}
            type="button"
            className="type-struct"
            title="Show this struct's layout"
            onClick={() => onOpenStruct(token.struct)}
          >
            {structs[token.struct]?.name ?? '?'}
          </button>
        ),
      )}
    </>
  );
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** A struct's definition, and how its fields are laid out in memory. */
export function StructInspector({
  struct,
  structs,
  backLabel,
  onBack,
  onOpenStruct,
}: {
  struct: TraceStruct;
  structs: readonly TraceStruct[];
  backLabel: string | undefined;
  onBack: () => void;
  onOpenStruct: (id: number) => void;
}) {
  const keyword = struct.loose ? 'unstruct' : 'struct';
  const padding = struct.fields.reduce((sum, field) => sum + field.padding, 0);
  const segments = struct.fields.flatMap((field) => [
    { key: field.name, label: field.name, bytes: field.size, padding: false },
    ...(field.padding
      ? [{ key: `${field.name}:pad`, label: '', bytes: field.padding, padding: true }]
      : []),
  ]);

  return (
    <>
      <div className="inspector-heading">
        {backLabel !== undefined && (
          <button className="inspector-back" onClick={onBack} title="Back to the selected node">
            <ArrowLeft size={13} /> {backLabel}
          </button>
        )}
        <strong>
          <span className="muted">{keyword}</span> {struct.name}
        </strong>
        <span className="muted">
          {plural(struct.size, 'byte')} · align {struct.align}
          {padding > 0 && ` · ${plural(padding, 'byte')} of padding`}
        </span>
      </div>
      <div className="struct-details">
        <section>
          <div className="inspector-label">Definition</div>
          <pre className="struct-definition">
            <code>
              {`struct ${struct.name} {\n`}
              {struct.fields.map((field) => (
                <Fragment key={field.name}>
                  {'  '}
                  {field.attributes && <span className="muted">{field.attributes} </span>}
                  {field.name}:{' '}
                  <TypeView tokens={field.type} structs={structs} onOpenStruct={onOpenStruct} />
                  {',\n'}
                </Fragment>
              ))}
              {'}'}
            </code>
          </pre>
        </section>
        <section>
          <div className="inspector-label">
            Memory layout{struct.loose && <span>tightly packed</span>}
          </div>
          {struct.size > 0 && (
            <div className="layout-bar" aria-hidden="true">
              {segments
                .filter((segment) => segment.bytes > 0)
                .map((segment) => (
                  <span
                    key={segment.key}
                    className={segment.padding ? 'padding' : undefined}
                    style={{ flexGrow: segment.bytes }}
                    title={`${segment.padding ? 'padding' : segment.label} · ${plural(segment.bytes, 'byte')}`}
                  >
                    {segment.label}
                  </span>
                ))}
            </div>
          )}
          <table className="layout-table">
            <thead>
              <tr>
                <th>Offset</th>
                <th>Field</th>
                <th>Size</th>
                <th>Align</th>
              </tr>
            </thead>
            <tbody>
              {struct.fields.map((field) => (
                <Fragment key={field.name}>
                  <tr>
                    <td>{field.offset}</td>
                    <td>
                      {field.name}:{' '}
                      <TypeView tokens={field.type} structs={structs} onOpenStruct={onOpenStruct} />
                    </td>
                    <td>{field.size || 'runtime-sized'}</td>
                    <td>{field.align}</td>
                  </tr>
                  {field.padding > 0 && (
                    <tr className="padding">
                      <td>{field.offset + field.size}</td>
                      <td>padding</td>
                      <td>{field.padding}</td>
                      <td />
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </>
  );
}
