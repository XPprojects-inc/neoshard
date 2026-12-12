//! Discovery and READY may advertise the standalone server's localhost defaults.
//! On another device those URLs point back at the client. Keep the working
//! instance address in that case, but respect dedicated public endpoints.

use std::net::IpAddr;

use http::Uri;

fn loopback(host: &str) -> bool {
    let host = host.trim_end_matches('.');
    host.eq_ignore_ascii_case("localhost")
        || host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .is_ok_and(|ip| ip.to_canonical().is_loopback())
}

fn usable(source: &str, target: &str, secure: &str, plain: &str) -> bool {
    let Ok(url) = target.parse::<Uri>() else {
        return false;
    };
    let Some(host) = url.host() else { return false };
    let tls = source.starts_with("https://") || source.starts_with("wss://");
    let scheme = url.scheme_str();
    if scheme != Some(secure) && (tls || scheme != Some(plain)) {
        return false;
    }
    if !loopback(host) {
        return true;
    }
    // A local installation can deliberately run a gateway on another port.
    // Bare localhost defaults must not discard the user's mapped port.
    source.parse::<Uri>().is_ok_and(|base| {
        base.host().is_some_and(|h| h.eq_ignore_ascii_case(host))
            && (url.port().is_some() || base.port().is_none())
    })
}

pub(crate) fn web(base: &str, advertised: &str, path: &str) -> String {
    if usable(base, advertised, "https", "http") {
        advertised.trim_end_matches('/').to_owned()
    } else {
        format!("{base}/{path}")
    }
}

pub(crate) fn gateway(base: &str, advertised: &str) -> String {
    if usable(base, advertised, "wss", "ws") {
        advertised.to_owned()
    } else {
        format!("{}/gateway", base.replacen("http", "ws", 1))
    }
}

pub(crate) fn resume(connected: &str, advertised: &str) -> String {
    if usable(connected, advertised, "wss", "ws") {
        advertised.to_owned()
    } else {
        connected.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_and_insecure_defaults_stay_on_the_instance() {
        let base = "https://chat.example:8443";
        for url in [
            "wss://LOCALHOST:443/gateway",
            "wss://127.0.0.1/gateway",
            "wss://[::1]:8080/gateway",
            "wss://[::ffff:127.0.0.1]:8080/gateway",
            "ws://chat.example/gateway",
        ] {
            assert_eq!(gateway(base, url), "wss://chat.example:8443/gateway");
        }
        assert_eq!(
            web(base, "http://chat.example/api/v1", "api/v1"),
            "https://chat.example:8443/api/v1"
        );
    }

    #[test]
    fn local_installations_and_split_services_still_work() {
        let local = "http://localhost:8080";
        let ws = "ws://localhost:8080/custom";
        assert_eq!(gateway(local, ws), ws);
        let split = "ws://localhost:9000/custom";
        assert_eq!(gateway(local, split), split);
        let default = "ws://localhost/gateway";
        assert_eq!(gateway(local, default), "ws://localhost:8080/gateway");
        let remote = "https://chat.example";
        let api = "https://api.example/custom/v1";
        assert_eq!(web(remote, api, "api/v1"), api);
        let gw = "wss://gw.example/socket?node=2";
        assert_eq!(gateway(remote, gw), gw);
        assert_eq!(resume(gw, "ws://localhost/gateway"), gw);
    }
}
