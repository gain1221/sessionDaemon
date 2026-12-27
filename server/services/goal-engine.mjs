// The CLI and node execute this same deterministic reducer. Only the owning
// process appends events. Neither a summary nor a tool can create a user event.
import { randomUUID, createHash } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import lockfile from 'proper-lockfile'
import { join } from 'node:path'

const terminal = new Set(['closed', 'done'])
const validAction = /^(merge|browser|deploy:[a-zA-Z0-9._-]{1,64})$/
const clean = (v, max = 240) => (typeof v === 'string' && v.trim().length <= max ? v.trim() : '')
const requireValue = (v, message) => {
  if (!v) throw new Error(message)
}
export const isOpen = (g) => !!g && !terminal.has(g.status)
export const runnable = (g) => isOpen(g) && ['active', 'waiting'].includes(g.status)
export const due = (g, now) => runnable(g) && g.wake <= now && !g.pending
export const digest = (text) => createHash('sha256').update(text).digest('hex')

// Deliberately narrow. No substring matches, quotes or inferred release grants.
export function parseUser(text) {
  if (typeof text !== 'string') return null
  const value = text.trim()
  const slash = /^\/goal(?:\s+([\s\S]*))?$/.exec(value)
  if (slash) {
    const args = (slash[1] || '').trim()
    if (/^(?:@|settle(?:\s|$)|resolve(?:\s|$))/.test(args)) return null
    if (!args || args === 'grants') return { op: 'show' }
    const [, op, arg] = /^(\S+)(?:\s+([\s\S]+))?$/.exec(args)
    if (
      ['pause', 'resume', 'close', 'revoke', 'grant', 'add', 'accept', 'bind', 'start'].includes(op)
    )
      return { op, arg: arg?.trim() || '' }
    return { op: 'start', arg: args }
  }
  if (
    /^(?:我)?(?:撤销|取消|收回)(?:本任务的?)?(?:所有)?(?:合并\s*MR|MR\s*合并|合并)(?:授权|权限)[。！]?$/i.test(
      value,
    )
  )
    return { op: 'revoke', arg: 'merge' }
  if (
    /^(?:本任务的?(?:所有)?\s*MR\s*我都授权(?:给)?你(?:评审通过后)?(?:自行)?合并|我授权你(?:评审通过后)?(?:自行)?合并本任务(?:的)?所有\s*MR)[。！]?$/i.test(
      value,
    )
  )
    return { op: 'grant', arg: 'merge' }
  return null
}

export function decide(g, { goal, role, action, target, head, reviewed, ci, approved }) {
  if (!runnable(g) || goal !== g.id || role !== 'owner') return 'deny:scope'
  if (!validAction.test(action) || !g.grants.some((a) => a.action === action))
    return 'missing:grant'
  if (g.pending) return 'wait:reconcile'
  if (action === 'merge') {
    if (!g.bindings.includes(target)) return 'missing:binding'
    if (!head || reviewed !== head || !ci || !approved) return 'wait:review-ci-head'
  }
  if (
    action.startsWith('deploy:') &&
    (!head || !g.criteria.some((x) => x.version === head && x.evidence && x.kind === 'drift'))
  )
    return 'wait:drift'
  return 'allow'
}

function criterion(label, kind = 'check') {
  requireValue(clean(label, 2000), '验收项不能为空或超过 2000 字符')
  return { label, kind, evidence: null, version: null }
}

function block(g, reason) {
  g.status = 'blocked'
  g.next = reason
  g.wake = 0
}

function active(g, now, next) {
  g.status = 'active'
  g.wake = now
  g.next = next
}

// Events are reduced against a private copy. A rejected/duplicate event never
// advances the revision. The input id set survives a change of goal.
export function reduce(previous, e) {
  const { type, now, data = {} } = e
  const g = previous ? structuredClone(previous) : null
  if (type === 'user' && data.op === 'start') {
    requireValue(!isOpen(g), '已有任务，先 /goal close 再开始新任务')
    const objective = clean(data.arg, 2000)
    requireValue(objective, '请提供不超过 2000 字的目标')
    return {
      id: e.goal,
      rev: 1,
      objective,
      source: e.input,
      status: 'active',
      grants: [],
      bindings: [],
      criteria: [criterion(objective)],
      actions: [],
      next: '核对终点，补充验收项并开始执行',
      wake: now,
      turns: 0,
      idle: 0,
      progress: 0,
      observed: 0,
      epoch: 1,
      pending: null,
      created: now,
      updated: now,
    }
  }
  requireValue(isOpen(g) && g.id === e.goal, '任务不存在或已结束')
  if (e.rev != null) requireValue(g.rev === e.rev, '任务已更新，请重新读取')
  if (type === 'user') {
    const { op, arg } = data
    if (op === 'close') {
      requireValue(!g.pending, '请先对账未决操作')
      g.status = 'closed'
      g.grants = []
      g.next = '用户关闭'
    } else if (op === 'pause') {
      g.status = 'paused'
      g.next = '用户暂停'
    } else if (op === 'resume') {
      g.delivery = null
      requireValue(!g.pending, '请先对账未决操作')
      active(g, now, '按最新版本核对未完成步骤')
      g.idle = g.turns = 0
      g.epoch++
    } else if (op === 'revoke' || op === 'grant') {
      requireValue(
        validAction.test(arg) || (op === 'revoke' && arg === 'all'),
        '可选 merge、browser 或 deploy:<服务名>',
      )
      g.grants = g.grants.filter((x) => arg !== 'all' && x.action !== arg)
      if (op === 'grant') {
        requireValue(g.grants.length < 16, '授权过多')
        g.grants.push({ action: arg, source: e.input, quote: data.quote, at: now })
      }
    } else if (op === 'bind') {
      requireValue(/^[1-9]\d{0,11}![1-9]\d{0,11}$/.test(arg), '格式 /goal bind 项目数字ID!MR编号')
      if (!g.bindings.includes(arg)) g.bindings.push(arg)
    } else if (op === 'add') {
      requireValue(g.criteria.length < 64, '验收项过多')
      g.criteria.push(criterion(arg))
    } else if (op === 'accept') {
      const x = g.criteria[Number(arg) - 1]
      requireValue(x && x.kind !== 'drift' && x.kind !== 'regression', '请选择普通验收项编号')
      x.evidence = '用户确认 ' + e.input
      x.version = g.version || 'manual'
      g.progress++
    } else throw new Error('未知目标指令')
  } else if (type === 'pause') {
    g.status = 'paused'
    g.next = data.reason
  } else if (type === 'settle') {
    requireValue(g.pending && g.pending.key === data.key, '操作已变化')
    const pending = g.pending
    g.pending = null
    g.epoch++
    g.actions.push({ ...pending, result: data.result, at: now })
    if (data.result === 'ok') {
      g.progress++
      if (pending.action.startsWith('deploy:')) {
        const check = criterion(pending.action + ' 部署后回归及观测', 'regression')
        check.required = pending.head
        g.criteria.push(check)
      }
    }
    if (g.status !== 'paused') {
      if (data.result === 'ok') active(g, now, '核验外部结果并继续剩余验收')
      else block(g, '操作未成功，请核查后恢复')
    }
  } else {
    requireValue(runnable(g) && !g.pending, '任务暂停或操作未决')
    if (type === 'intent') {
      requireValue(!g.actions.some((x) => x.key === data.key && x.result === 'ok'), '操作已完成')
      g.pending = { ...data, at: now }
      g.next = '等待操作回执，超时先对账'
    } else if (type === 'report') {
      const { op, index, kind, label, evidence, version, next, seconds, proof, ref } = data
      if (op === 'add') {
        requireValue(
          g.criteria.length < 64 && !g.criteria.some((x) => x.label === label),
          '重复或过多的验收项',
        )
        g.criteria.push(criterion(label, kind === 'drift' ? 'drift' : 'check'))
      } else if (op === 'evidence') {
        const item = g.criteria[index - 1]
        requireValue(
          item && clean(evidence, 500) && clean(version, 100),
          '缺少验收编号、版本或证据',
        )
        requireValue(!item.required || version === item.required, '回归版本不符')
        requireValue(!g.version || version === g.version, '证据与当前验收版本不符')
        if (item.evidence !== evidence || item.version !== version) g.progress++
        requireValue(
          proof?.goal === g.id &&
            proof.epoch === g.epoch &&
            (proof.version ?? null) === (g.version ?? null),
          '工具结果已失效',
        )
        if (!g.version) g.version = version
        requireValue(
          clean(ref, 160) && clean(proof?.tool, 160) && /^[a-f0-9]{64}$/.test(proof?.hash),
          '缺少可追溯的工具结果',
        )
        item.proof = { ref, ...proof }
        item.evidence = evidence
        item.version = version
      } else if (op === 'version') {
        requireValue(clean(version, 100), '版本不能为空')
        if (g.version !== version) {
          g.version = version
          g.epoch++
          for (const x of g.criteria)
            if (!x.required && x.version !== version) x.evidence = x.version = null
        }
      } else if (op === 'complete') {
        requireValue(
          g.criteria.every(
            (x) => x.evidence && x.version && (!g.version || x.required || g.version === x.version),
          ),
          '仍有未通过验收项',
        )
        g.status = 'done'
        g.next = '验收完成'
        g.grants = []
      } else {
        requireValue(clean(next), '请说明下一步或阻塞原因')
        if (op === 'wait') {
          requireValue(
            Number.isInteger(seconds) && seconds >= 5 && seconds <= 86400,
            '复查间隔 5–86400 秒',
          )
          g.status = 'waiting'
          g.wake = now + seconds * 1000
          g.next = next
        } else if (op === 'block') block(g, next)
        else if (op === 'next') active(g, now, next)
        else throw new Error('未知报告')
      }
    } else if (type === 'turn') {
      g.turns++
      g.idle = g.progress === g.observed && !data.work ? g.idle + 1 : 0
      g.observed = g.progress
      if (g.turns >= 32 || g.idle >= 2)
        block(g, '达到轮次上限或连续两轮无进展，请核对后 /goal resume')
      else if (g.status === 'active') g.wake = now + 3000
    } else if (type === 'consumed') {
      requireValue(g.delivery?.id === data.id, '回执不匹配')
      g.delivery = null
    } else if (type === 'wake') {
      requireValue(!g.delivery && clean(data.id, 100) && due(g, now), '未到复查时间')
      active(g, now, g.next)
      if (!data.local) g.delivery = { id: data.id, at: now }
      g.wake = now + 180000
    } else if (type === 'diagnose') block(g, data.reason)
    else throw new Error('未知事件')
  }
  g.rev++
  g.updated = now
  return g
}

export function projection(g) {
  if (!g || !isOpen(g)) return ''
  const pending = g.criteria
    .map((x, i) => (x.evidence ? null : [i + 1, x.kind, x.label.slice(0, 120), x.required]))
    .filter(Boolean)
  return JSON.stringify({
    goal: g.id,
    revision: g.rev,
    epoch: g.epoch,
    status: g.status,
    objective: g.objective.slice(0, 600),
    grants: runnable(g) ? g.grants.map((a) => [a.action, a.source]) : [],
    boundMR: g.bindings.slice(-12),
    pending: pending.slice(0, 8),
    remaining: pending.length,
    version: g.version,
    next: g.next,
    wake: g.status === 'waiting' ? g.wake : undefined,
    reconcile: g.pending,
    turns: g.turns,
  })
}

export function describe(g) {
  if (!g)
    return '用 /goal <目标> 开始。/goal pause | resume | close | grants | grant merge | revoke all'
  return [
    g.status + ' · ' + g.objective,
    g.next,
    ...(g.pending
      ? ['对账编号 ' + g.pending.key + ' · ' + g.pending.target + ' @ ' + g.pending.head]
      : []),
    ...g.grants.map((a) => a.action + ' ← ' + a.quote + ' (' + a.source + ')'),
    ...g.criteria.map(
      (x, i) =>
        i +
        1 +
        '. ' +
        (x.evidence ? '✓ ' : '○ ') +
        x.label +
        (x.evidence ? ' · ' + x.version + ' ' + x.evidence : ''),
    ),
  ].join('\n')
}

// Append-only authoritative history. Serialize CAS and append under a short
// exclusive lock. Read a complete prefix only, repair torn tails on next write.
export function ledger(root, owner, clock = Date.now) {
  const dir = join(root, 'goals', digest(owner))
  const path = join(dir, 'events.jsonl')
  let cache = null,
    bytes = 0,
    size = -1,
    seen = new Set()
  function read(repair = false) {
    if (!existsSync(path)) return null
    const length = statSync(path).size
    if (cache && length === size) return structuredClone(cache)
    const raw = readFileSync(path, 'utf8')
    const end = raw.lastIndexOf('\n') + 1
    if (end !== raw.length && repair) {
      const tmp = path + '.repair'
      writeFileSync(tmp, raw.slice(0, end), { mode: 0o600 })
      renameSync(tmp, path)
    }
    requireValue(end >= bytes, '任务记录异常缩短')
    for (const line of raw.slice(bytes, end).split('\n')) {
      if (!line) continue
      const event = JSON.parse(line)
      requireValue(event.schema === 1 && event.seq === (cache?.seq || 0) + 1, '任务事件不连续')
      cache = { ...reduce(cache, event), seq: event.seq }
      if (event.input) seen.add(event.input)
      bytes += line.length + 1
    }
    if (end === raw.length) size = length
    return structuredClone(cache)
  }
  function append(event) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const release = lockfile.lockSync(path, { realpath: false, stale: 10000 })
    try {
      const state = read(true)
      if (event.input && seen.has(event.input)) return state
      const e = { ...event, schema: 1, seq: (state?.seq || 0) + 1, now: clock() }
      const result = { ...reduce(state, e), seq: e.seq }
      const out = openSync(path, 'a', 0o600)
      try {
        appendFileSync(out, JSON.stringify(e) + '\n')
        fsyncSync(out)
      } finally {
        closeSync(out)
      }
      return result
    } finally {
      release()
    }
  }
  function user(text, input = String(randomUUID())) {
    const command = parseUser(text)
    const state = read()
    if (!command || command.op === 'show') return state
    return append({
      type: 'user',
      goal: command.op === 'start' ? randomUUID() : state?.id,
      input,
      data: { ...command, quote: text.slice(0, 240) },
    })
  }
  return { read, append, user, path }
}
