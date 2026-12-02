/**
 * aluno.js — página pública do gabarito (/gabaritos/?...&id=PROVA), aberta pelo QR da folha.
 * Roda o captcha (Cloudflare Turnstile) e consulta POST /gabaritos/publico/{id}.
 * O servidor só devolve as respostas depois do horário de liberação definido pelo professor.
 */
(function () {
  "use strict";

  const LOCAL = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  const API = LOCAL ? "http://localhost:8080" : API_BASE_URL;            // API_BASE_URL vem de /js/api.js
  const SITEKEY = LOCAL ? "1x00000000000000000000AA" : "0x4AAAAAAD-q8VKxCHMmIDHR"; // chave de teste em localhost
  const ACAO = "gabaritos-aluno";
  const FUSO = "America/Sao_Paulo";

  const $ = (s) => document.querySelector(s);
  const params = new URLSearchParams(location.search);
  const id = (params.get("id") || "").trim();
  let widget = null, ocupado = false;

  function estado(tipo, linhas) {
    const box = $("#estado");
    box.className = "gab-box gab-estado " + (tipo || "");
    box.replaceChildren(...linhas.map((t) => { const p = document.createElement("p"); p.textContent = t; return p; }));
  }

  function quando(iso) {
    const d = new Date(iso);
    const data = d.toLocaleDateString("pt-BR", { timeZone: FUSO });
    const hora = d.toLocaleTimeString("pt-BR", { timeZone: FUSO, hour: "2-digit", minute: "2-digit" });
    return `${data} às ${hora} (horário de Brasília)`;
  }

  function contexto() {
    const partes = [];
    if (params.get("codcred")) partes.push(`Disciplina ${params.get("codcred")}`);
    if (params.get("turma")) partes.push(`turma ${params.get("turma")}`);
    if (params.get("data")) partes.push(`prova de ${params.get("data")}`);
    if (partes.length) $("#contexto").textContent = partes.join(" · ") + ".";
    if (id) $("#prova-id").textContent = "PROVA " + id;
  }

  function mostrarGabarito(lista) {
    const corpo = $("#tabela-corpo");
    corpo.replaceChildren(...lista.map((g) => {
      const tr = document.createElement("tr");
      const q = document.createElement("td"); q.className = "q"; q.textContent = /^\d$/.test(g.item) ? "0" + g.item : g.item;
      const r = document.createElement("td");
      if (g.resposta === "ANULADA") { r.className = "anulada"; r.textContent = "Anulada (vale para todos)"; }
      else { r.className = "r"; r.textContent = g.resposta; }
      tr.append(q, r);
      return tr;
    }));
    $("#tabela").hidden = false;
  }

  async function consultar(token) {
    if (ocupado) return;
    ocupado = true;
    $("#de-novo").hidden = true;
    estado("", ["Consultando o gabarito…"]);
    try {
      const resp = await fetch(`${API}/gabaritos/publico/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ captcha: token }),
      });
      const dados = await resp.json().catch(() => ({}));
      if (resp.status === 404) {
        estado("erro", ["Prova não encontrada.", "Confira se você escaneou o QR code da sua própria folha de respostas."]);
      } else if (resp.status === 429) {
        estado("erro", ["Muitas consultas seguidas desta rede.", "Espere um minuto e toque em Verificar de novo."]);
        $("#de-novo").hidden = false;
      } else if (!resp.ok) {
        estado("erro", [dados.detail || "Não foi possível consultar o gabarito agora.", "Toque em Verificar de novo."]);
        $("#de-novo").hidden = false;
      } else if (dados.liberado && Array.isArray(dados.gabarito)) {
        $("#ts").hidden = true;
        estado("ok", ["Gabarito publicado. Confira abaixo a resposta de cada questão."]);
        mostrarGabarito(dados.gabarito);
      } else {
        estado("espera", dados.liberacao_em
          ? [`O gabarito desta prova será publicado em ${quando(dados.liberacao_em)}.`, "Volte a este endereço depois desse horário."]
          : ["O gabarito desta prova ainda não foi publicado.", "Volte a este endereço depois do término da prova."]);
        $("#de-novo").hidden = false;
      }
    } catch (e) {
      estado("erro", ["Sem conexão com o servidor.", "Confira a internet e toque em Verificar de novo."]);
      $("#de-novo").hidden = false;
    } finally {
      ocupado = false;
    }
  }

  function iniciarCaptcha(tentativas) {
    if (!window.turnstile) {
      if (tentativas > 150) { estado("erro", ["Não foi possível carregar a verificação de segurança.", "Recarregue a página."]); return; }
      setTimeout(() => iniciarCaptcha(tentativas + 1), 100);
      return;
    }
    widget = window.turnstile.render("#ts", {
      sitekey: SITEKEY,
      action: ACAO,
      language: "pt-br",
      callback: (token) => consultar(token),
      "error-callback": () => { estado("erro", ["A verificação de segurança falhou.", "Toque em Verificar de novo."]); $("#de-novo").hidden = false; },
      "expired-callback": () => { if (widget !== null) window.turnstile.reset(widget); },
    });
  }

  $("#de-novo").addEventListener("click", () => {
    $("#de-novo").hidden = true;
    estado("", ["Confirmando que você não é um robô…"]);
    if (window.turnstile && widget !== null) window.turnstile.reset(widget); else iniciarCaptcha(0);
  });

  contexto();
  if (!/^[A-Za-z0-9_.-]{1,80}$/.test(id)) {
    $("#ts").hidden = true;
    estado("", ["Para ver o gabarito, escaneie o QR code impresso na sua folha de respostas."]);
  } else {
    iniciarCaptcha(0);
  }
})();
