import React from 'react';

interface CodeBlockProps {
  code: string;
  language: 'kotlin' | 'xml' | 'toml' | 'properties' | 'cpp' | 'text';
  compact?: boolean;
}

const KOTLIN_KEYWORDS = new Set([
  'package', 'import', 'class', 'data', 'enum', 'sealed', 'interface', 'object', 'companion',
  'fun', 'val', 'var', 'private', 'public', 'override', 'suspend', 'return', 'if', 'else',
  'when', 'for', 'while', 'in', 'try', 'catch', 'finally', 'throw', 'true', 'false', 'null',
  'is', 'as', 'this', 'super', 'const', 'lateinit', 'by', 'apply', 'also', 'let', 'run',
  'plugins', 'android', 'defaultConfig', 'buildTypes', 'buildFeatures', 'compileOptions',
  'dependencies', 'implementation', 'testImplementation', 'androidTestImplementation',
  'debugImplementation', 'alias', 'platform',
]);

const CPP_KEYWORDS = new Set([
  'const', 'char', 'int', 'bool', 'void', 'static', 'while', 'for', 'if', 'else', 'return',
  'break', 'true', 'false', 'NULL', 'size_t', 'uint16_t', 'esp_err_t', 'camera_fb_t',
  'camera_config_t', 'httpd_handle_t', 'httpd_req_t', 'httpd_config_t', 'httpd_uri_t',
]);

function renderTokenizedLine(
  line: string,
  language: CodeBlockProps['language']
): React.ReactNode {
  if (language === 'text') return line || ' ';

  const trimmed = line.trimStart();
  if (
    (language === 'kotlin' || language === 'cpp') &&
    (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed.startsWith('*/'))
  ) {
    return <span className="text-[#6E7787]">{line}</span>;
  }
  if ((language === 'toml' || language === 'properties') && trimmed.startsWith('#')) {
    return <span className="text-[#6E7787]">{line}</span>;
  }
  if (language === 'xml' && trimmed.startsWith('<!--')) {
    return <span className="text-[#6E7787]">{line}</span>;
  }
  if (language === 'cpp' && trimmed.startsWith('#')) {
    return <span className="text-[#D4A7FF]">{line}</span>;
  }
  if (language === 'toml' && trimmed.startsWith('[')) {
    return <span className="text-[#F5C400] font-medium">{line}</span>;
  }
  if (language === 'properties') {
    const eq = line.indexOf('=');
    if (eq > 0) {
      return (
        <>
          <span className="text-[#93C5FD]">{line.slice(0, eq)}</span>
          <span className="text-[#9BA3B0]">=</span>
          <span className="text-[#86EFAC]">{line.slice(eq + 1)}</span>
        </>
      );
    }
    return line || ' ';
  }
  if (language === 'xml') {
    const parts = line.split(/(".*?"|<\/?[a-zA-Z0-9:_-]+|\/>|>)/g);
    return parts.map((part, idx) => {
      if (!part) return null;
      if (part.startsWith('"') && part.endsWith('"')) {
        return <span key={idx} className="text-[#86EFAC]">{part}</span>;
      }
      if (part.startsWith('<') || part === '>' || part === '/>') {
        return <span key={idx} className="text-[#93C5FD]">{part}</span>;
      }
      return <span key={idx} className="text-[#CBD5E1]">{part}</span>;
    });
  }

  // Kotlin & C++ inline tokenization (strings, comments, keywords, numbers, annotations)
  const keywords = language === 'cpp' ? CPP_KEYWORDS : KOTLIN_KEYWORDS;
  const regex = /(\/\/.*$|"(?:\\.|[^"\\])*"|@[A-Za-z_][A-Za-z0-9_]*|\b[A-Za-z_][A-Za-z0-9_]*\b|\b\d+(?:\.\d+)?[fFLu]?\b)/g;
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let k = 0;

  while ((match = regex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(<span key={k++}>{line.slice(lastIndex, match.index)}</span>);
    }
    const token = match[0];
    if (token.startsWith('//')) {
      nodes.push(<span key={k++} className="text-[#6E7787]">{token}</span>);
    } else if (token.startsWith('"')) {
      nodes.push(<span key={k++} className="text-[#86EFAC]">{token}</span>);
    } else if (token.startsWith('@')) {
      nodes.push(<span key={k++} className="text-[#F5C400]">{token}</span>);
    } else if (keywords.has(token)) {
      nodes.push(<span key={k++} className="text-[#C4B5FD] font-medium">{token}</span>);
    } else if (/^\d/.test(token)) {
      nodes.push(<span key={k++} className="text-[#FDBA74]">{token}</span>);
    } else if (/^[A-Z][A-Za-z0-9_]*$/.test(token)) {
      nodes.push(<span key={k++} className="text-[#93C5FD]">{token}</span>);
    } else {
      nodes.push(<span key={k++} className="text-[#E5E7EB]">{token}</span>);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < line.length) {
    nodes.push(<span key={k++}>{line.slice(lastIndex)}</span>);
  }

  return nodes.length > 0 ? nodes : ' ';
}

export function CodeBlock({ code, language, compact = false }: CodeBlockProps) {
  const lines = code.replace(/\n$/, '').split('\n');

  return (
    <div
      className={`overflow-x-auto font-mono ${
        compact ? 'text-[12px] leading-5' : 'text-[13px] leading-[1.6]'
      }`}
    >
      <table className="w-full border-collapse">
        <tbody>
          {lines.map((line, index) => (
            <tr key={index} className="hover:bg-[#1B1F26]/70">
              {!compact && (
                <td
                  aria-hidden="true"
                  className="w-12 select-none border-r border-[#262B34]/70 pr-3 pl-4 text-right text-[#5C6473] tabular-nums align-top"
                >
                  {index + 1}
                </td>
              )}
              <td className={`${compact ? 'px-3 py-0.5' : 'px-4'} whitespace-pre text-[#E5E7EB]`}>
                {renderTokenizedLine(line, language)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
