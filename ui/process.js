"use strict";

// 공정 탭에 공통으로 쓰는 선택기, 지표 카드와 검사 결과.
const ProcessUI = (() => {
  const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);
  const kst = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  });
  function stamp(value) {
    const at = new Date(value);
    return value != null && Number.isFinite(+at) ? kst.format(at).replaceAll("-", ".") : "—";
  }
  const clock = value => stamp(value).slice(-8);

  function select(container, {label, icon: symbol = "grid", options, value, onChange}) {
    const wrapper = document.createElement("label");
    wrapper.className = "process-select";
    const enabled = options.length > 1;
    wrapper.innerHTML = `${icon(symbol, 16)}<span></span>${enabled ? icon("chevron", 15) : ""}`;
    const input = document.createElement("select");
    input.setAttribute("aria-label", label);
    input.disabled = !enabled;
    for (const option of options) input.add(new Option(option.label, option.value));
    if (value != null) input.value = String(value);
    const reflect = () => {
      const text = input.selectedOptions[0]?.text || label;
      wrapper.querySelector("span").textContent = text;
      input.title = `${label} · ${text}`;
    };
    reflect();
    input.onchange = () => {
      reflect();
      onChange(input.value);
      // 선택 후 영역 전체를 다시 그린 경우에도 키보드 포커스를 돌려준다.
      if (!input.isConnected) {
        container.querySelector(`select[aria-label="${CSS.escape(label)}"]`)?.focus({preventScroll: true});
      }
    };
    wrapper.append(input);
    container.append(wrapper);
    return input;
  }

  const steps = names => `<div class="process-steps" aria-label="공정 순서">${
    names.map(name => `<span>${esc(name)}</span>`).join(icon("arrow", 15))
  }</div>`;

  // 누락된 시점은 비워 둔다. 마지막 값이 없으면 이전 값을 끝점으로 옮기지 않는다.
  function mini(values, id) {
    const valid = values.filter(Number.isFinite);
    if (!valid.length) return "";
    const lo = Math.min(...valid), hi = Math.max(...valid);
    const x = i => values.length === 1 ? 99 : 3 + 96 * i / (values.length - 1);
    const y = value => lo === hi ? 29 : 47 - 36 * (value - lo) / (hi - lo);
    const parts = [];
    for (let i = 0; i < values.length; i++) {
      if (!Number.isFinite(values[i])) continue;
      const first = i;
      let path = `M${x(i)} ${y(values[i])}`;
      while (Number.isFinite(values[i + 1])) {
        i++;
        path += `L${x(i)} ${y(values[i])}`;
      }
      if (i !== first) {
        parts.push(`<path d="${path}V58H${x(first)}Z" fill="url(#${id})"/>
          <path d="${path}" fill="none" stroke="currentColor" stroke-width="2"/>`);
      }
      if (first === i || i === values.length - 1) {
        parts.push(`<circle cx="${x(i)}" cy="${y(values[i])}" r="3.4" fill="currentColor" stroke="var(--panel)"/>`);
      }
    }
    return `<svg class="process-spark" aria-hidden="true" viewBox="0 0 104 60">
      <defs><linearGradient id="${id}" x2="0" y2="1">
        <stop stop-color="currentColor" stop-opacity=".35"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/>
      </linearGradient></defs>${parts.join("")}</svg>`;
  }

  function stats(container, cards, verdict) {
    const focused = container.contains(document.activeElement);
    const {level, title, note, rule, link, onClick} = verdict;
    const symbol = ["ok", "alert", "alert", "info"][level] || "info";
    container.classList.add("process-stats");
    container.innerHTML = `<div class="process-metrics">${cards.map((item, i) =>
      `<article class="process-stat" style="--tone:${esc(item.color)}">
        <h3>${icon(item.icon, 17)}${esc(item.label)}</h3>
        <strong>${esc(item.value)} <small>${esc(item.unit)}</small></strong>
        <small>${esc(item.hint)}</small>${mini(item.values || [], "metric-" + i)}
      </article>`).join("")}</div>
      <section class="process-verdict ${styles[level] || "unknown"}">
        <h3>${icon(symbol, 19)}${esc(title)}</h3><p>${esc(note)}</p>
        <div><small>${esc(rule)}</small>${link && onClick ? `<button type="button">${esc(link)}${icon("next", 14)}</button>` : ""}</div>
      </section>`;
    const button = container.querySelector("button");
    if (button) {
      button.onclick = onClick;
      if (focused) button.focus({preventScroll: true});
    }
  }

  function csv(filename, rows) {
    const field = value => {
      let text = String(value ?? "");
      if (/^\s*[=+\-@]/.test(text) && !Number.isFinite(Number(text))) text = "'" + text;
      return /[,"\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    };
    const text = "\uFEFF" + rows.map(row => row.map(field).join(",")).join("\r\n");
    const a = document.createElement("a");
    const url = URL.createObjectURL(new Blob([text], {type:"text/csv;charset=utf-8;"}));
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return {select, steps, stats, csv, esc, stamp, clock};
})();
