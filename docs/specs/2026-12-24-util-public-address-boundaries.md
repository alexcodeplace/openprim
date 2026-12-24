# Is this address on the public internet?

`@openprim/util/public-address` tells public addresses from private ones, and `@openprim/util/public-address/node` is a `fetch` that connects to public ones only.

## Why

A server that sends requests to an address somebody typed can be made to talk to its own network: a database, an admin page, the metadata service of a cloud. Checking the text of the address stops the plain cases. It can't stop a public name that points to a private address, or one that changes between the check and the connection. Only the moment of connecting can.

## Names and addresses

| Call | Result |
| --- | --- |
| `isPublicIp(address)` | Whether an IPv4 or IPv6 address, without brackets, is on the public internet |
| `isPublicHost(hostname)` | The same for a hostname of a `URL`: a public IP address, or a full name outside the private endings |
| `publicUrl(value, { protocols?, ports? })` | The `URL`, or `null` |

- What can't be read is not public, such as `012.1.1.1`, which some systems read as `10.1.1.1`. No function throws.
- IPv4: every range that [IANA](https://www.iana.org/assignments/iana-ipv4-special-registry/) lists as not globally reachable, the relays of 6to4, multicast and the reserved block. Also `168.63.129.16`, a public address where the platform of Azure answers its own machines.
- IPv6: only `2000::/3`, without 6to4 addresses, documentation and `2001::/23`, which has Teredo, ORCHID and benchmarking. So `::1`, `fc00::/7`, `fe80::/10`, IPv4-mapped and NAT64 addresses are not public.
- Names: at least two labels, a last label that is no number, and none of the endings `local`, `localhost`, `localdomain`, `internal`, `intranet`, `private`, `lan`, `home`, `corp`, `svc`, `consul`, `invalid`, `test`, `onion` and `arpa`. A dot at the end changes nothing.
- `publicUrl` refuses a user name or password, IP addresses in any notation, and a port. `protocols` is `['https:']` by default, and `ports: 'any'` allows other ports. `URL` has already turned `0x7f.1` and `2130706433` into `127.0.0.1`.

## A fetch for Node

`publicFetch` has the signature of `fetch`. It looks a name up while it connects, and refuses when any of the addresses is not public, so there is no gap in which the name could change. It connects to the address it has checked. It never follows a redirect: the answer is returned as it is. A refusal is a `NotPublicError`, with `host` and not the address that the name leads to. The class and `isNotPublicError(error)` are in `@openprim/util/public-address`, so that code for Workers can name them, too.

- An answer without a body (204, 205 and 304) closes the connection, whatever the server still sends. After a 101 there is an error.
- A body is read to its end before it is sent, so that the request says how long it is.
- It asks for an answer that is not compressed, because it unpacks none. An app that sets `accept-encoding` gets the bytes as they come.

It is meant for `outboundFetch({ fetch: publicFetch })`, which adds deadlines and limits.

On Cloudflare Workers the global `fetch` can't reach a private network unless the Worker has a binding for it, so `publicUrl` and the global `fetch` are enough there, together with the compatibility flag `global_fetch_strictly_public`. The flag is required: without it, a request to a host in the zone of the Worker goes straight to the origin, past the protection of Cloudflare.

## First consumers

`@openprim/notifications` checks the endpoints of web push with `publicUrl` instead of its own list, and gives each 10 seconds, and `@openprim/webhooks` checks the addresses it sends to.

## Not included

- A list of allowed hosts. The app has its own.
- Proxies. A proxy looks names up itself, so `publicFetch` ignores proxy settings.
