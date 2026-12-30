---
title: "chatbot-v2: a document chatbot for an SME, and its first home on k3s"
pubDatetime: 2026-12-30T00:00:00+01:00
tags:
  - llm
  - rag
  - kubernetes
  - k3s
  - gitops
description: "An open source chatbot that answers questions from an SME's documents with any OpenAI-compatible LLM, the design decisions behind it, and what it took to run it on a small k3s cluster."
---

> **A note on names.** As in my [previous post](/posts/2026-12-24-ha-k3s-cluster-in-a-company-lab),
> ACME is a fictitious company, and so are the host names and tailnets below. The project itself
> is real and public.

My [last post](/posts/2026-12-24-ha-k3s-cluster-in-a-company-lab) ended with "Next for this
cluster: some real workloads." This is the first one.

[chatbot-v2](https://github.com/B-AROL-O/chatbot-v2) is a chatbot for a small or medium
enterprise (SME). It answers questions about the company's own documents: machine manuals,
order confirmations, certifications, the reports a manufacturer collects over the years. It is
open source under the MIT license, it runs with any OpenAI-compatible LLM, and it ships as
container images and a Helm chart. I work on it with [@aleche28](https://github.com/aleche28) and,
for a good share of the commits, with [Claude Code](https://claude.com/claude-code).

This post covers what the chatbot does, the design decisions I would reuse in any similar
project, and what happened when I deployed it on `k3s-acme`.

## What it does

You ask a question in a chat window, and the answer streams back. Behind it, the backend gives
an LLM a system prompt and a few tools, and runs a loop: the model decides which tool to call,
the backend runs it and returns the result, and the loop repeats until the model writes an
answer. There are three domains, each with its own prompt and tools:

- **documents**: the company's document library, indexed from a document management service or
  an S3-compatible bucket. The tools search it (by meaning and by keyword) and read specific
  pages, so an answer can point to the page it came from.
- **CDO records**: order confirmations, with structured data in SQLite and the documents in a
  vector store. Here the model can write SQL.
- **machine manuals**: a vector store of manuals.

The documents domain is the main one. Ask it for a torque value or a maintenance interval and
it asks you for the machine's serial number first, because the right manual depends on the
machine.

## The architecture

```mermaid
flowchart LR
  user([User])
  subgraph fe[Frontend]
    gradio[Gradio UI]
  end
  subgraph be[FastAPI backend]
    api[POST /chat/message<br/>SSE stream]
    loop[Tool-call loop]
    filter[Access filter]
  end
  llm[OpenAI-compatible LLM]
  subgraph stores[Data stores]
    chroma[(Chroma vectors)]
    bm25[(BM25 keyword index)]
    sqlite[(SQLite)]
  end
  subgraph ingest[Ingestion, offline]
    docsvc[Document service]
    s3[S3 bucket]
  end
  user --> gradio -->|HTTP + SSE| api --> loop
  loop <-->|completions + tool calls| llm
  loop --> filter --> chroma
  loop -.-> bm25
  loop --> sqlite
  docsvc -->|chunk + embed| chroma
  s3 -->|chunk + embed| chroma
```

Since release 2.7.0 there are three container images, one per role: the backend, the Gradio
frontend, and the ingestion commands. Only the chat completions leave the backend: embeddings
are computed locally.

## Design decisions worth stealing

The repository keeps its architecture decisions as ADRs, and a few of them apply well beyond
this project.

**The backend owns all the logic; frontends are thin.** The Gradio app imports nothing from the
backend. It speaks only HTTP and Server-Sent Events, the same contract a future company portal
will use. So the demo frontend is also the first test of the real API.

**LLM-written SQL is untrusted input, so it gets two locks.** The SQL tool accepts only
`SELECT` and `WITH` statements, and it also opens the database read-only. A statement that gets
past the first check still can't write. Neither layer may be weakened because the other one
"is enough".

**Filter access before retrieval, not after.** At ingestion, each chunk is stamped with business
keys only: document ID, category, the machine's serial number, the customer. No user or group
IDs. At query time, the caller's identity becomes a filter on those keys, and documents the
caller may not see are excluded before the search runs. They are not just ranked lower, and the
LLM never sees the filter. Permission changes need no reindexing. Keyword search follows the
same rule: its hits are only candidates, fetched again under the same filter.

**Hybrid retrieval.** Dense vectors are good at meaning and bad at part numbers. A BM25 keyword
index is the opposite. By default, once the keyword index is built, the documents tool runs
both and fuses the results with reciprocal rank fusion.

**Any OpenAI-compatible endpoint.** Ollama, vLLM, a hosted API, or LiteLLM in front of
something else: the backend only needs chat completions with tool calling.

**Small local models on ONNX Runtime.** Release 2.7.0 moved the embedding model and the optional
reranker from PyTorch to ONNX Runtime. The vectors are the same, so nothing needed reindexing.
On a small test store, the backend's memory after a search went from about 1,330 MB to 570 MB,
and the first search from 7 s to 1.3 s. On nodes with 4 GiB of RAM, like the ones below, that
difference matters.

## Releasing often

Version 2.0.0 was published on November 29, 2026. By December 26 there had been eight more
stable releases, up to 2.7.0. Each release publishes the images with its version as the tag, and
the [changelog](https://github.com/B-AROL-O/chatbot-v2/blob/main/CHANGELOG.md) says what to
change before you upgrade. 2.5.0 was mostly security fixes, 2.6.0 added an optional shared login
for the Gradio page and an optional reranker, and 2.7.0 split the images and moved to ONNX
Runtime.

## Running it on `k3s-acme`

`k3s-acme` is the three-node k3s cluster from the previous post, managed by Argo CD.

**The chart comes straight from Git.** The project has no Helm chart repository: releases are
Git tags. Argo CD handles that well. The Application has three sources: the upstream chart at a
release tag, the values file from my infrastructure repository, and a folder with the rest (the
namespace, a SealedSecret with the LLM key, an Ingress). One catch: the chart at a release tag
still names the previous release as its `appVersion`, because the version bump lands after the
tag. So `image.tag` is always set explicitly, next to the tag.

**Tailnet-only, on purpose.** The Gradio frontend works only with the backend's development
authentication mode, where every caller is trusted. That is fine when the only way in is the
tailnet. A Tailscale operator Ingress makes the UI its own device on the tailnet, with a real
Let's Encrypt certificate for its `ts.net` name. There is no public route.

**The LLM takes the long way round.** The model is Qwen (`qwen3.8`) on Ollama, on a GPU machine
in another part of the lab that the cluster's LAN can't reach directly. Its Open WebUI is
published through my home reverse proxy, so a chat request leaves the company over HTTPS,
crosses the proxy at home, and comes back over Tailscale. Before deploying anything I checked
that path from every node and from a pod, and that the model returned proper tool calls through
it. In use, the first token of an answer arrived after 14 s for the first question, while the
model loaded, and after 4 s for the second.

**A CPU type from 2003.** The backend started; the Gradio pod crash-looped on

```text
NumPy was built with baseline optimizations: (X86_V2) but your machine doesn't support
```

The VMs had never been given a CPU type, so Proxmox presented them with `qemu64`, a baseline
x86-64 CPU without SSE4.2 or POPCNT. Modern NumPy wheels need x86-64-v2. The fix was one line of
Terraform per VM, applied one node at a time with a drain first. I chose `x86-64-v2` rather than
Proxmox's default `x86-64-v2-AES`, because the oldest host has no AES-NI, and rather than `host`,
which would break live migration between hosts with different CPUs.

**Measure, then size.** The chart's own CI asks for 4 GiB for the backend, which a node with
4 GiB of RAM can't schedule. I started at 1.5 GiB, measured 104 MiB after real chats with empty
stores (on 2.5.0), and lowered the request to 512 MiB, keeping a 3 GiB limit for when the stores
are full. The upgrade to 2.7.0 came a few days later.

**An Argo CD surprise.** Applying that change failed with every application showing `Unknown`:
`argocd-repo-server` had restarted during the node drains and left a stale `index.lock` in its cached
Git checkout. Restarting it fixed it. Applications here sync only on request, so the
error had been invisible until someone tried to sync.

## What's next

The stores are still empty, so the chatbot can talk but has nothing to cite yet. Next come
choosing the document source, ingesting it, and deciding who on the tailnet may query real
documents, which may mean switching to proper authentication. Then a monitor, and a timing of the
first chat after a long idle period.

If you build something similar, the repository's [ADRs](https://github.com/B-AROL-O/chatbot-v2/tree/main/docs/adr)
are the quickest way into the reasoning, and the issues are open.

<!-- EOF -->
