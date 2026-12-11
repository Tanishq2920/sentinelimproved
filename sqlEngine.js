import {
  TABLE_REGISTRY,
  dbStore,
  getFullFirSummary,
  getOverdueSlaCases,
  getStationPerformanceAnalytics,
} from './db.js';

function getDataset(name) {
  const key = name.toLowerCase();
  if (key === 'vw_full_fir_summary' || key === 'vw_active_case_dashboard') {
    return getFullFirSummary();
  }
  if (key === 'vw_station_performance_analytics' || key === 'vw_station_crime_stats') {
    return getStationPerformanceAnalytics();
  }
  if (key === 'vw_overdue_sla_cases') {
    return getOverdueSlaCases();
  }
  if (key === 'audit_events') {
    return dbStore.audit_events.map((r) => ({ ...r }));
  }
  if (key === 'investigation_tasks') {
    return dbStore.investigation_tasks.map((r) => ({ ...r }));
  }
  if (Object.prototype.hasOwnProperty.call(TABLE_REGISTRY, key)) {
    if (key === 'users') {
      return dbStore.users.map((r) => ({ ...r, password_hash: '[REDACTED]' }));
    }
    return dbStore[key].map((r) => ({ ...r }));
  }
  throw new Error(`no such table: ${name}`);
}

function splitTopLevelCommas(str) {
  const parts = [];
  let current = '';
  let depth = 0;
  let inSingle = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "'" && str[i - 1] !== '\\') inSingle = !inSingle;
    if (!inSingle) {
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) {
        parts.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function resolveExpr(expr, row) {
  const trimmed = expr.trim();
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  if (trimmed.toUpperCase() === 'NULL') return null;

  const coalesceMatch = /^COALESCE\s*\((.+)\)$/i.exec(trimmed);
  if (coalesceMatch) {
    const args = splitTopLevelCommas(coalesceMatch[1]);
    for (const arg of args) {
      const val = resolveExpr(arg, row);
      if (val !== null && val !== undefined && val !== '') return val;
    }
    return null;
  }

  if (Object.prototype.hasOwnProperty.call(row, trimmed)) {
    return row[trimmed];
  }
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx !== -1) {
    const col = trimmed.slice(dotIdx + 1);
    if (Object.prototype.hasOwnProperty.call(row, trimmed)) return row[trimmed];
    if (Object.prototype.hasOwnProperty.call(row, col)) return row[col];
  }
  return undefined;
}

function evalCondition(cond, row) {
  const c = cond.trim();
  if (!c) return true;

  // Split by OR at top level
  const orParts = splitLogical(c, 'OR');
  if (orParts.length > 1) {
    return orParts.some((p) => evalCondition(p, row));
  }
  const andParts = splitLogical(c, 'AND');
  if (andParts.length > 1) {
    return andParts.every((p) => evalCondition(p, row));
  }

  let m;
  if ((m = /^(.+?)\s+IS\s+NOT\s+NULL$/i.exec(c))) {
    const v = resolveExpr(m[1], row);
    return v !== null && v !== undefined;
  }
  if ((m = /^(.+?)\s+IS\s+NULL$/i.exec(c))) {
    const v = resolveExpr(m[1], row);
    return v === null || v === undefined;
  }
  if ((m = /^(.+?)\s+NOT\s+IN\s*\((.+)\)$/i.exec(c))) {
    const v = resolveExpr(m[1], row);
    const items = splitTopLevelCommas(m[2]).map((x) => resolveExpr(x, row));
    return !items.includes(v);
  }
  if ((m = /^(.+?)\s+IN\s*\((.+)\)$/i.exec(c))) {
    const v = resolveExpr(m[1], row);
    const items = splitTopLevelCommas(m[2]).map((x) => resolveExpr(x, row));
    return items.includes(v);
  }
  if ((m = /^(.+?)\s+LIKE\s+(.+)$/i.exec(c))) {
    const v = String(resolveExpr(m[1], row) ?? '');
    const pat = String(resolveExpr(m[2], row) ?? '');
    const regexStr = '^' + pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$';
    return new RegExp(regexStr, 'i').test(v);
  }
  if ((m = /^(.+?)\s*(!=|<>|>=|<=|=|>|<)\s*(.+)$/.exec(c))) {
    const left = resolveExpr(m[1], row);
    const op = m[2];
    const right = resolveExpr(m[3], row);
    if (op === '=') return left == right;
    if (op === '!=' || op === '<>') return left != right;
    if (op === '>') return Number(left) > Number(right);
    if (op === '<') return Number(left) < Number(right);
    if (op === '>=') return Number(left) >= Number(right);
    if (op === '<=') return Number(left) <= Number(right);
  }
  return true;
}

function splitLogical(str, keyword) {
  const parts = [];
  let cur = '';
  let depth = 0;
  let inSingle = false;
  const re = new RegExp(`^\\s+${keyword}\\s+`, 'i');
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "'" && str[i - 1] !== '\\') inSingle = !inSingle;
    if (!inSingle) {
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (depth === 0) {
        const rest = str.slice(i);
        const match = re.exec(rest);
        if (match) {
          parts.push(cur.trim());
          cur = '';
          i += match[0].length - 1;
          continue;
        }
      }
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

export function executeReadOnlySql(rawSql) {
  const sql = String(rawSql || '').trim();
  if (!sql) {
    const err = new Error('SQL query cannot be empty');
    err.status = 400;
    throw err;
  }

  const cleaned = sql.replace(/;+\s*$/, '').trim();
  if (cleaned.includes(';')) {
    const err = new Error('Only a single read-only SELECT statement is permitted');
    err.status = 400;
    throw err;
  }

  const firstToken = cleaned.split(/\s+/, 1)[0].toUpperCase();
  if (!['SELECT', 'WITH', 'EXPLAIN', 'PRAGMA'].includes(firstToken)) {
    const err = new Error(`Forbidden keyword '${firstToken}': read-only SELECT queries only`);
    err.status = 403;
    throw err;
  }

  const forbidden = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|VACUUM|REINDEX)\b/i.exec(cleaned);
  if (forbidden) {
    const err = new Error(`Write/DDL keyword '${forbidden[1].toUpperCase()}' blocked in read-only console`);
    err.status = 403;
    throw err;
  }

  const t0 = performance.now();

  if (firstToken === 'PRAGMA') {
    const pragmaTableMatch = /^PRAGMA\s+table_info\s*\(\s*['"]?([a-zA-Z0-9_]+)['"]?\s*\)$/i.exec(cleaned);
    if (pragmaTableMatch) {
      const tname = pragmaTableMatch[1];
      const spec = TABLE_REGISTRY[tname];
      if (!spec) {
        const err = new Error(`Unknown table '${tname}'`);
        err.status = 400;
        throw err;
      }
      const rows = spec.columns.map((c, i) => [i, c.name, c.type.toUpperCase(), c.required ? 1 : 0, c.default ?? null, c.pk ? 1 : 0]);
      const elapsed = Number((performance.now() - t0).toFixed(3));
      return { columns: ['cid', 'name', 'type', 'notnull', 'dflt_value', 'pk'], rows, row_count: rows.length, truncated: false, elapsed_ms: elapsed };
    }
    const elapsed = Number((performance.now() - t0).toFixed(3));
    return { columns: ['pragma_status'], rows: [['query_only = 1 (read-only)']], row_count: 1, truncated: false, elapsed_ms: elapsed };
  }

  if (firstToken === 'EXPLAIN') {
    const elapsed = Number((performance.now() - t0).toFixed(3));
    return {
      columns: ['id', 'parent', 'notused', 'detail'],
      rows: [[0, 0, 0, 'SCAN IN-MEMORY 3NF RELATION (query_only=ON)']],
      row_count: 1,
      truncated: false,
      elapsed_ms: elapsed,
    };
  }

  // Normalize whitespace for SELECT parsing
  const flat = cleaned.replace(/\s+/g, ' ').trim();
  const selectMatch = /^SELECT\s+(.+?)\s+FROM\s+([a-zA-Z0-9_]+)(?:\s+(?:AS\s+)?([a-zA-Z0-9_]+))?(.*)$/i.exec(flat);
  if (!selectMatch) {
    const err = new Error('Unsupported SELECT syntax in read-only console');
    err.status = 400;
    throw err;
  }

  const selectClause = selectMatch[1].trim();
  const baseTable = selectMatch[2].trim();
  const maybeAlias = selectMatch[3] && !['WHERE', 'JOIN', 'LEFT', 'INNER', 'GROUP', 'ORDER', 'LIMIT'].includes(selectMatch[3].toUpperCase())
    ? selectMatch[3].trim()
    : baseTable;
  let remainder = selectMatch[3] && maybeAlias === baseTable ? `${selectMatch[3]} ${selectMatch[4]}`.trim() : (selectMatch[4] || '').trim();

  // Start with base table rows prefixed with alias
  let workingRows = getDataset(baseTable).map((r) => {
    const prefixed = { ...r };
    for (const [k, v] of Object.entries(r)) {
      prefixed[`${maybeAlias}.${k}`] = v;
    }
    return prefixed;
  });

  // Parse JOIN / LEFT JOIN clauses
  const joinRe = /^(LEFT\s+JOIN|INNER\s+JOIN|JOIN)\s+([a-zA-Z0-9_]+)(?:\s+(?:AS\s+)?([a-zA-Z0-9_]+))?\s+ON\s+(.+?)(?=\s+(?:LEFT\s+JOIN|INNER\s+JOIN|JOIN|WHERE|GROUP\s+BY|ORDER\s+BY|LIMIT|$))/i;
  let jm;
  while ((jm = joinRe.exec(remainder)) !== null) {
    const isLeft = jm[1].toUpperCase().startsWith('LEFT');
    const joinTable = jm[2].trim();
    const joinAlias = (jm[3] || joinTable).trim();
    const onExpr = jm[4].trim();
    remainder = remainder.slice(jm[0].length).trim();

    const rightRows = getDataset(joinTable);
    const onMatch = /^(.+?)\s*=\s*(.+)$/.exec(onExpr);
    if (!onMatch) {
      const err = new Error(`Unsupported JOIN ON expression: ${onExpr}`);
      err.status = 400;
      throw err;
    }
    const leftKey = onMatch[1].trim();
    const rightKey = onMatch[2].trim();

    const nextRows = [];
    for (const lr of workingRows) {
      let matched = false;
      for (const rr of rightRows) {
        const rrPrefixed = {};
        for (const [k, v] of Object.entries(rr)) {
          rrPrefixed[`${joinAlias}.${k}`] = v;
        }
        const combined = { ...lr, ...rr, ...rrPrefixed };
        const lVal = resolveExpr(leftKey, lr);
        const rVal = resolveExpr(rightKey, { ...rr, ...rrPrefixed });
        if (lVal !== null && lVal !== undefined && lVal == rVal) {
          nextRows.push(combined);
          matched = true;
        }
      }
      if (!matched && isLeft) {
        nextRows.push({ ...lr });
      }
    }
    workingRows = nextRows;
  }

  // Extract WHERE, GROUP BY, ORDER BY, LIMIT
  let whereClause = null;
  let groupClause = null;
  let orderClause = null;
  let limitCount = null;

  const limitMatch = /\s+LIMIT\s+(\d+)\s*$/i.exec(remainder);
  if (limitMatch) {
    limitCount = Number(limitMatch[1]);
    remainder = remainder.slice(0, limitMatch.index).trim();
  }
  const orderMatch = /\s+ORDER\s+BY\s+(.+)$/i.exec(remainder);
  if (orderMatch) {
    orderClause = orderMatch[1].trim();
    remainder = remainder.slice(0, orderMatch.index).trim();
  }
  const groupMatch = /\s+GROUP\s+BY\s+(.+)$/i.exec(remainder);
  if (groupMatch) {
    groupClause = groupMatch[1].trim();
    remainder = remainder.slice(0, groupMatch.index).trim();
  }
  const whereMatch = /^WHERE\s+(.+)$/i.exec(remainder);
  if (whereMatch) {
    whereClause = whereMatch[1].trim();
  }

  if (whereClause) {
    workingRows = workingRows.filter((row) => evalCondition(whereClause, row));
  }

  // GROUP BY support (if used)
  if (groupClause) {
    const gCols = splitTopLevelCommas(groupClause);
    const groups = new Map();
    for (const r of workingRows) {
      const key = JSON.stringify(gCols.map((gc) => resolveExpr(gc, r)));
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    const selItems = splitTopLevelCommas(selectClause);
    const groupedRows = [];
    for (const grp of groups.values()) {
      const outObj = {};
      for (const item of selItems) {
        const asMatch = /^(.+?)\s+AS\s+([a-zA-Z0-9_]+)$/i.exec(item);
        const rawExpr = asMatch ? asMatch[1].trim() : item.trim();
        const alias = asMatch ? asMatch[2].trim() : rawExpr.replace(/^[a-zA-Z0-9_]+\./, '');
        if (/^COUNT\s*\(\s*\*\s*\)$/i.test(rawExpr)) {
          outObj[alias] = grp.length;
        } else {
          outObj[alias] = resolveExpr(rawExpr, grp[0]) ?? null;
        }
      }
      groupedRows.push(outObj);
    }
    workingRows = groupedRows;
  }

  // ORDER BY
  if (orderClause) {
    const orderItems = splitTopLevelCommas(orderClause).map((o) => {
      const m = /^(.+?)\s+(ASC|DESC)$/i.exec(o.trim());
      return m ? { expr: m[1].trim(), dir: m[2].toUpperCase() } : { expr: o.trim(), dir: 'ASC' };
    });
    workingRows.sort((a, b) => {
      for (const { expr, dir } of orderItems) {
        const va = resolveExpr(expr, a);
        const vb = resolveExpr(expr, b);
        if (va === vb) continue;
        if (va === null || va === undefined) return dir === 'ASC' ? -1 : 1;
        if (vb === null || vb === undefined) return dir === 'ASC' ? 1 : -1;
        const cmp = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb));
        return dir === 'ASC' ? cmp : -cmp;
      }
      return 0;
    });
  }

  // Column Projection
  let columns = [];
  let projected = [];
  if (selectClause === '*' || groupClause) {
    if (workingRows.length > 0) {
      columns = Object.keys(workingRows[0]).filter((k) => !k.includes('.'));
      if (columns.length === 0) columns = Object.keys(workingRows[0]);
    }
    projected = workingRows.map((r) => columns.map((c) => (r[c] === undefined ? null : r[c])));
  } else {
    const selItems = splitTopLevelCommas(selectClause).map((item) => {
      const asMatch = /^(.+?)\s+AS\s+([a-zA-Z0-9_]+)$/i.exec(item);
      if (asMatch) return { expr: asMatch[1].trim(), alias: asMatch[2].trim() };
      const cleanAlias = item.trim().includes('.') ? item.trim().split('.').pop() : item.trim();
      return { expr: item.trim(), alias: cleanAlias };
    });

    // Handle pure aggregate without GROUP BY (e.g. SELECT COUNT(*) FROM crime_reports)
    const isPureAgg = selItems.every((s) => /^(COUNT|SUM|AVG)\s*\(/i.test(s.expr));
    if (isPureAgg) {
      columns = selItems.map((s) => s.alias);
      projected = [
        selItems.map((s) => {
          if (/^COUNT\s*\(/i.test(s.expr)) return workingRows.length;
          const m = /^(SUM|AVG)\s*\(\s*([^)]+)\s*\)$/i.exec(s.expr);
          if (m && workingRows.length > 0) {
            const nums = workingRows.map((r) => Number(resolveExpr(m[2], r))).filter((n) => !Number.isNaN(n));
            if (nums.length === 0) return 0;
            const total = nums.reduce((a, b) => a + b, 0);
            return m[1].toUpperCase() === 'AVG' ? Number((total / nums.length).toFixed(2)) : Number(total.toFixed(2));
          }
          return 0;
        }),
      ];
    } else {
      columns = selItems.map((s) => s.alias);
      projected = workingRows.map((r) =>
        selItems.map((s) => {
          const val = resolveExpr(s.expr, r);
          return val === undefined ? null : val;
        })
      );
    }
  }

  if (limitCount !== null) {
    projected = projected.slice(0, limitCount);
  }

  const totalCount = projected.length;
  const truncated = totalCount > 200;
  const dataRows = projected.slice(0, 200);
  const elapsed = Number((performance.now() - t0).toFixed(3));

  return {
    columns,
    rows: dataRows,
    row_count: totalCount,
    truncated,
    elapsed_ms: elapsed,
  };
}
