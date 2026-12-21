# Family viewing plan

This is a design proposal. The pilot has no public gateway.

1. At home, use a browser-trusted HTTPS name and direct LAN WebRTC. Avoid sending local media through an external server.
2. Before remote use, add per-person access with a strict allowlist and revocable sessions. Authorize the camera list and every SDP offer. Keep the origin private. A possible entry point is [Cloudflare Access email PINs](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/). Use individual accounts with MFA where practical. Never give viewers recorder credentials.
3. Outside the home, use an outbound HTTPS tunnel for the site and signaling, then try direct WebRTC. Add a [TURN relay](https://developers.cloudflare.com/realtime/turn/) with short-lived credentials for restrictive networks. HTTPS alone does not transport the WebRTC media. Measure bandwidth costs and startup separately for direct and relayed sessions.
4. Require a test with an authorized phone on cellular, a denied user, a revoked session and a local Wi-Fi client. Verify the relay does not keep unused streams open. Check that the phone can view from a browser without a VPN.

Keep remote viewing disabled until these controls are implemented and tested.
