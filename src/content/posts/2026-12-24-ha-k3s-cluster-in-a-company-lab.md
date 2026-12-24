---
title: "Building a highly available k3s cluster in a company lab"
pubDatetime: 2026-12-24T00:00:00+01:00
ogImage: "../../assets/2026-12-24-ha-k3s-cluster-in-a-company-lab-og.png"
tags:
  - kubernetes
  - k3s
  - proxmox
  - gitops
  - homelab
description: "Three k3s control-plane VMs on Proxmox, Argo CD with Sealed Secrets, Longhorn with off-site backups, and a Cloudflare tunnel that a corporate firewall would not let through."
---

![Architecture overview: three k3s nodes, each with etcd and a Longhorn disk, on three Proxmox hosts in the ACME lab in Torino, behind a kube-vip API address. Above them, the corporate firewall lets traffic out to GitHub, Cloudflare and an S3 backup bucket on port 443, while the Cloudflare tunnel port 7844 is not open](/assets/2026-12-24-ha-k3s-cluster-in-a-company-lab/architecture.png)

_Three control-plane VMs, one per Proxmox host, with outbound traffic on port 443 only._

> **A note on names.** ACME is a fictitious company, and so are the host names, IP addresses,
> domains and tailnets in this post. If you want to know the real company, my
> [LinkedIn profile](https://www.linkedin.com/in/gmacario/) makes it easy to guess.

Between August and December 2026 I built `k3s-acme`, a small but highly available Kubernetes
cluster in the ACME lab in Torino. It runs on three virtual machines on Proxmox, it is managed
entirely through GitOps, and it serves a demo application to the public internet. Well, almost:
the last part ran into the corporate firewall, and that story is at the end of this post.

I already run [k3s](https://k3s.io/) at home, so this was not a first cluster. I also had a
second template: Davide Macario's [`dmhosted-infra`](https://github.com/davmacario/dmhosted-infra),
his own home-lab cluster, which already ran Argo CD, Sealed Secrets, Longhorn and a Cloudflare
tunnel, and whose notes saved me more than one dead end. The point was to
do it properly from the start: a written plan, one step at a time, and every command's real
output pasted back into the plan, so that the plan slowly turns into the install log. I did
most of the work pair-programming with [Claude Code](https://claude.com/claude-code). This
post is the condensed version of that log.

## The plan first

Before touching anything I wrote down the decisions, each with its reasons:

| Decision | Choice |
| - | - |
| Nodes | Three VMs on Proxmox, designed to spread across hosts as the lab grows |
| Cluster network | A dedicated lab LAN (`10.20.0.0/24` here), not the tailnet |
| Public exposure | A Cloudflare tunnel on a personal domain, so no corporate DNS or account is needed |
| Manifest delivery | Argo CD from day one, with Sealed Secrets |
| Storage | Longhorn |
| VM lifecycle | Terraform (OpenTofu) owns the VM; Ansible owns everything inside it |
| Node OS | Ubuntu Server 26.04 LTS |

Then the work was cut into eleven phases, each one a GitHub issue with its own definition of
done: prerequisites, a Proxmox API token, Terraform scaffolding, the VMs, k3s itself, ingress
and certificates, storage, GitOps, the public tunnel, observability and hardening, and finally
this write-up.

## The architecture at a glance

This is where everything runs, and how traffic gets in and out. The dotted path is the
Cloudflare tunnel, which the corporate firewall blocks (more on that at the end).

```mermaid
flowchart TB
  user([internet user])
  me([Me, on the tailnet])
  gh[(GitHub repository)]
  cf[Cloudflare]
  s3[(S3 bucket, off-site)]

  subgraph home[Home]
    npm[Nginx Proxy Manager<br/>whoami-lab.example.org]
    kuma[Uptime Kuma]
  end

  subgraph acme["ACME lab, Torino"]
    fw{{Corporate firewall<br/>outbound 443 only}}
    subgraph red["Lab LAN 10.20.0.0/24"]
      vip[/kube-vip VIP 10.20.0.14/]
      lb[/MetalLB pool 10.20.0.40-49/]
      subgraph pve1[Proxmox host pve1]
        n1[k3s-acme-node1<br/>10.20.0.11]
      end
      subgraph pve2[Proxmox host pve2]
        n2[k3s-acme-node2<br/>10.20.0.12]
      end
      subgraph pve3[Proxmox host pve3]
        n3[k3s-acme-node3<br/>10.20.0.13]
      end
    end
  end

  vip --- n1 & n2 & n3
  lb --- n1 & n2 & n3
  user -->|HTTPS| npm
  npm -->|Tailscale| red
  kuma -->|Tailscale| red
  me -->|Tailscale: kubectl, UIs| red
  red -->|443| fw
  fw -->|DNS-01 API| cf
  fw -->|Git pulls| gh
  fw -->|backups| s3
  red -.->|"cloudflared, port 7844"| fw
  fw -.-x|blocked| cf
  user -.->|whoami-lab.example.com| cf
```

_Three k3s nodes, one VM on each of three Proxmox hosts in the ACME lab, share one LAN with a
kube-vip address for the API and a MetalLB pool for services. Visitors reach the public demo
app through a proxy at home, which forwards over Tailscale; I reach the cluster over Tailscale
too. Outbound, the firewall lets through only port 443: Git, certificate DNS checks and
off-site backups. The Cloudflare tunnel's port 7844 is blocked._

And this is what runs inside the cluster. Argo CD deploys all of it from Git, itself included.

```mermaid
flowchart LR
  gh[(GitHub repository)]
  lan([Lab LAN clients])
  npm([Home Nginx Proxy Manager])

  subgraph k3s["k3s-acme: everything in here is deployed by Argo CD from Git"]
    argo[Argo CD<br/>app of apps]
    ss[Sealed Secrets<br/>controller]
    traefik[Traefik<br/>MetalLB address]
    tts[Traefik, tailnet-only<br/>Tailscale operator]
    cfd[cloudflared]
    whoami[whoami]
    ui[Longhorn and<br/>Argo CD UIs]
    cm[cert-manager]
    lh[(Longhorn<br/>3 replicas, one per host)]
    sup[system-upgrade-controller<br/>upgrades k3s]
  end

  cf[Cloudflare]
  s3[(S3 bucket, off-site)]

  gh -->|"pull main:<br/>a merge is a deploy"| argo
  argo -->|SealedSecrets| ss
  lan --> traefik
  npm -->|Tailscale| tts
  traefik --> whoami
  tts --> whoami
  tts --> ui
  cfd -.-> traefik
  cfd -.-x|"7844 blocked<br/>at the firewall"| cf
  cm -->|DNS-01| cf
  lh -->|daily backup| s3
```

_Inside the cluster, Argo CD pulls everything from the `main` branch on GitHub, so a merge is a
deploy. There are two Traefik instances: one for the lab LAN and one reachable only over
Tailscale, which serves the Longhorn and Argo CD UIs and receives the public demo traffic from
the home proxy. cert-manager gets certificates through Cloudflare, Longhorn backs up daily to
S3, and the idle `cloudflared` can't get past the firewall._

## Why VMs, and why not the tailnet

There were no spare physical servers, and a hypervisor brings a lot for free: snapshots,
backups, live migration, and rebuilding a node from Terraform in minutes. So each node is an
Ubuntu cloud-image VM with 2 vCPU, 4 GiB of RAM, a 40 GB root disk and a separate 20 GB disk
for Longhorn.

At the start the lab had only one Proxmox host, so all three VMs lived there. The control plane
was highly available, but the host was not. When two more hosts joined, I spread the VMs one
per host. Each move was an online migration driven from Terraform, and the VMs kept their
addresses, so k3s never noticed. Now losing a physical host costs one etcd member, not quorum.

Every node also joins Tailscale, which is how I reach the cluster, but Tailscale is not the
cluster network. [kube-vip](https://kube-vip.io/) gives the control plane a virtual IP by
answering ARP on a shared layer-2 segment, and a tailnet has no such thing. So the cluster
lives on the lab LAN, and the addressing plan is small:

| Purpose | Address |
| - | - |
| Nodes 1–3 | `10.20.0.11`–`.13` |
| Control-plane VIP (kube-vip) | `10.20.0.14` |
| MetalLB pool for `LoadBalancer` services | `10.20.0.40`–`.49` |

My first proposal collided with two live hosts. A ping sweep and a look at the DHCP server's
configuration caught it before anything was installed, which is a good argument for writing the
plan down first.

## Installing k3s

k3s goes on with the [k3s-ansible](https://github.com/timothystewart6/k3s-ansible) collection,
the same one I use at home: three servers with embedded etcd, flannel as the CNI, and no taint
on the servers, so they run workloads too. The bundled Traefik is turned off so that Traefik
can be installed with Helm and managed like every other add-on. Secrets encryption at rest is
on from the very first install.

Ubuntu 26.04 was the one unknown, since none of my other clusters ran it yet. It turned out to
be fine, both for the k3s prerequisites and for Longhorn's (`open-iscsi`, `nfs-common`,
`cryptsetup`, `dmsetup`).

## The add-ons

The platform is the same set I run at home:

- **Traefik** behind MetalLB, plus a second Traefik instance exposed only on the tailnet
  through the Tailscale Kubernetes operator, for internal UIs.
- **cert-manager** with Let's Encrypt and Cloudflare DNS-01, so certificates work even for
  hostnames that are never reachable from outside.
- **Longhorn** for persistent volumes, with three replicas. Since the VMs moved to separate
  hosts, each replica sits on a different physical machine.
- **system-upgrade-controller** for k3s upgrades.

Two traps cost me some time:

- **Every Traefik `IngressRoute` needs `spec.ingressClassName`.** The Traefik chart version
  here filters `IngressRoute`s by that field. An `IngressRoute` without it is ignored: requests
  get a 404, and nothing in cert-manager, Traefik's logs or the resource's status says why. My
  home cluster's older chart uses an annotation instead, so copying manifests across hid it.
- **Two default StorageClasses.** After Longhorn was installed, both `local-path` and
  `longhorn` were marked as the default. I had already hit this at home; removing the
  annotation from `local-path` fixes it.

## GitOps from day one

At home I apply manifests by hand with `kubectl apply` and `helm upgrade`. Over time that has
meant drift between Git and the cluster, and secrets that had to be retrofitted. With an empty
cluster I could choose differently.

`k3s-acme` is managed by [Argo CD](https://argo-cd.readthedocs.io/) as an app of apps. A root
`Application` tracks a folder of `Application`s on the `main` branch, with automated sync, prune
and self-heal. The layout comes straight from Davide's
[`dmhosted-infra`](https://github.com/davmacario/dmhosted-infra), as does the `whoami` demo app.
Each add-on uses the multi-source pattern: the upstream Helm chart at a pinned
version, plus a values file from the repository. **A merge to `main` is a deploy.**

Every secret the cluster uses is committed only as a
[Sealed Secret](https://github.com/bitnami-labs/sealed-secrets): the Cloudflare DNS token, the
Tailscale OAuth client, the tunnel credentials, Argo CD's own repository credential. The
controller's private key was backed up before anything was sealed; without it, a rebuilt cluster
could not decrypt anything in Git. Sealed Secrets protects secrets in Git, and encryption at rest
protects them in etcd. Neither replaces the other.

### The CPU problem that was a memory problem

Installing Argo CD was the roughest phase. All seven of its pods landed on the first node, which
sat at 98–99% CPU while the other two idled at 15–20%. `argocd-server` and `argocd-repo-server`
kept failing their liveness probes and being restarted. Worse, etcd slowed down for the whole
cluster: for a moment all three API servers answered `/readyz` with a 503.

It looked like CPU contention, but `kubectl top pods` never added up. The answer was in the
Proxmox summary for that VM: **memory at 101.84%**, 3.06 GiB used of 3 GiB, with no swap. The
kernel was reclaiming memory nonstop, and that burns CPU in a way no single process gets blamed
for. The fix was to give every node 4 GiB, which was my original proposal before I talked
myself into 3 GiB to save host RAM. I also started syncing heavy applications one at a time.

### A credential that expired, twice

Argo CD needs a token to read the repository. My first one was the token of my own `gh` CLI
session, and it went stale within minutes: Argo CD reported "Invalid username or token", and
the message was exactly right. I replaced it with a fine-grained personal access token limited
to that one repository, read-only.

Three months later that token expired too. Every `Application` went to sync status `Unknown`.
Nothing running was affected, but no merge was being deployed either. The fix had a nice
chicken-and-egg twist: Argo CD could not fetch the new credential from Git, because reading Git
was what was broken. So I sealed the new token and applied it by hand, then committed the same
sealed file so that Git and the cluster agreed again. The new token expires in a year, and
there is a reminder a week before.

## Backups, monitoring and hardening

- **Off-site backups.** All three hosts share one server room, so Longhorn now backs up daily
  to an S3-compatible bucket outside the building. A backup is only real once it has been
  restored, so I wrote a file to a volume, backed it up, restored it into a new volume and read
  it back.
- **Monitoring.** I decided not to run Prometheus yet. The cluster is watched by the Uptime
  Kuma instance I already run, including a check that calls the API server with a read-only
  service account and asks for etcd's readiness. A trimmed Prometheus stack can come when a
  workload actually needs metrics.
- **Hardening.** Password login over SSH is off on the nodes, secrets are encrypted at rest
  (verified on all three nodes), and k3s upgrades go through the system-upgrade-controller.
- **A rolling reboot** of each node, one at a time, proved the cluster stays up while it
  happens.

## The firewall

The goal was a demo application, [`whoami`](https://github.com/traefik/whoami), reachable from
the public internet through a [Cloudflare tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/).
A tunnel needs no inbound ports: `cloudflared` runs inside the cluster and dials out to
Cloudflare's edge. ACME IT agreed to an outbound tunnel for demo apps like this one early on.

So I created the tunnel, sealed its credentials, pointed `whoami-lab.example.com` at it and let
Argo CD deploy it. The certificate for that hostname was issued without trouble. The tunnel
never connected. `cloudflared`'s own diagnostics were blunt:

```text
UDP Connectivity  region1.v2.argotunnel.com  FAIL    QUIC connection failed
TCP Connectivity  region1.v2.argotunnel.com  FAIL    HTTP/2 connection is blocked or unreachable
ERROR: Allow outbound QUIC traffic on port 7844 or use HTTP2.
ERROR: Allow outbound TCP on port 7844.
```

`cloudflared` talks to the edge on port 7844, over QUIC (UDP) or HTTP/2 (TCP). The corporate
firewall lets outbound HTTPS on port 443 through, which is why the DNS-01 challenge (just calls
to the Cloudflare API) worked, but it blocks 7844 in both protocols. Forcing `protocol: http2`
does not help when TCP 7844 is blocked too. Approving "an outbound tunnel" in principle is not
the same as opening the port it needs, and the fix is a firewall rule only ACME IT can add.

So `whoami` is published another way. My home reverse proxy (Nginx Proxy Manager) terminates
TLS for `whoami-lab.example.org` and forwards it over Tailscale to the cluster's tailnet-only
Traefik, where a dedicated `IngressRoute` sends it to `whoami` and nothing else. Before turning it
on I wrote down what it exposes: one hostname that echoes the request back, with no login, no
data and nothing to change.

I first meant it as a stopgap until the firewall rule arrived. In the end I made it the
permanent route, and decided not to ask for the rule at all, at least until something changes on
ACME IT's side. The proxy already does the job, with a valid certificate, and it needs nothing
from anyone else. The tunnel stays in Git, scaled to zero, so bringing it back is a one-line
change. The rule that keeps this honest is the scope: it is still a company service published
through a personally run proxy, so it stays limited to this one demo app. Anything else that
needs to be public gets its own decision.

## What I would tell myself in August

- **Write the plan, then let it become the log.** Real command output under each step made
  every later problem easier to diagnose, and it is the only reason this post could be written.
- **Check the hypervisor's view of a VM before blaming the workload.** The "CPU problem" was
  visible in one line of the Proxmox summary.
- **GitOps from an empty cluster is cheap; retrofitting it is not.**
- **Ask about the port, not just the permission.** An approved outbound tunnel still needs its
  port opened.
- **Placement is not enforced.** Nothing in Proxmox or Longhorn stops two VMs from ending up
  on the same host again. Three replicas only mean three hosts if somebody checks.

Next for this cluster: some real workloads.

<!-- EOF -->
