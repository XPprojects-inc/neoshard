//! A successful Resume replays events. A fresh Ready only gives us channel
//! summaries, so fetch any missing messages without trusting the history cache.

use super::{Core, HttpResponse, Purpose, api, upd, update, v1};
use crate::outbox::OutboxEvent;

const PAGE: usize = 100;

pub(super) struct Gap {
    after: u64,
    through: u64,
    retry_at: u64,
    failures: u32,
}

impl Core {
    /// Compare the old cache with the new Ready before replacing channel metadata.
    /// Keep a cursor for inactive conversations, but only fetch the visible one.
    pub(super) fn record_gaps(&mut self, ready: &v1::Ready) {
        self.http
            .retain(|_, p| !matches!(p, Purpose::CatchUp { .. }));
        let mut previous = std::mem::take(&mut self.gaps);
        let me = self.cache.me_id();
        if me == 0 || ready.user.as_ref().map(|u| u.id) != Some(me) {
            return;
        }
        let channels = ready.guilds.iter().flat_map(|g| &g.channels);
        for ch in channels.chain(&ready.private_channels) {
            let cid = ch.id;
            let after = if let Some(gap) = previous.remove(&cid) {
                // Another disconnect in the middle of pagination. A live message
                // may already be newer than the missing range.
                gap.after
            } else if let Some(last) = self.cache.messages.get(&cid).and_then(|v| v.back()) {
                // An HTTP send can succeed while the gateway is down. It does
                // not mean we saw everything that preceded that message.
                self.cache
                    .channel(cid)
                    .map(|c| c.last_message_id)
                    .filter(|id| *id != 0)
                    .map_or(last.id, |id| id.min(last.id))
            } else if self.cache.reached_start.get(&cid) == Some(&true) {
                // This conversation was empty. Its channel snowflake predates
                // its messages. The API treats after=0 as the newest page.
                cid
            } else if self.selected == Some(cid) {
                // No local history yet. Fetch the newest page like LoadHistory.
                0
            } else {
                continue;
            };
            if ch.last_message_id > after {
                self.gaps.insert(
                    cid,
                    Gap {
                        after,
                        through: ch.last_message_id,
                        retry_at: 0,
                        failures: 0,
                    },
                );
            }
        }
    }

    pub(super) fn pump_catchup(&mut self, now: u64) {
        let Some(cid) = self.selected else { return };
        let Some(gap) = self.gaps.get(&cid) else {
            return;
        };
        if !self.online || !self.is_ready() || gap.retry_at > now {
            return;
        }
        if self.cache.channel(cid).is_none() {
            self.gaps.remove(&cid);
            return;
        }
        if self
            .http
            .values()
            .any(|p| matches!(p, Purpose::CatchUp { channel_id } if *channel_id == cid))
        {
            return;
        }
        let mut path = format!("/channels/{cid}/messages?limit={PAGE}");
        if gap.after != 0 {
            path.push_str(&format!("&after={}", gap.after));
        }
        self.http(Purpose::CatchUp { channel_id: cid }, "GET", &path, None);
    }

    pub(super) fn finish_catchup(&mut self, cid: u64, r: HttpResponse, now: u64) {
        let Some(mut gap) = self.gaps.remove(&cid) else {
            return;
        };
        if self.cache.channel(cid).is_none() {
            return;
        }
        if r.status != 200 {
            if matches!(r.status, 0 | 408 | 429 | 500..=599) && gap.failures < 5 {
                let delay = (1_000u64 << gap.failures).max(r.retry_after_ms);
                gap.retry_at = now.saturating_add(delay);
                gap.failures += 1;
                self.gaps.insert(cid, gap);
            }
            return;
        }
        let Ok(page) = serde_json::from_str::<Vec<v1::Message>>(&r.body) else {
            return;
        };
        // The API returns ascending pages. Stop at the fixed Ready boundary,
        // even in busy channels where live messages keep arriving.
        let full = page.len() == PAGE;
        let reached_start = gap.after == 0 && !full;
        let mut cursor = gap.after;
        let mut messages = Vec::new();
        for m in page {
            if m.channel_id != cid || m.id <= cursor || m.id > gap.through {
                continue;
            }
            cursor = m.id;
            // A live update or another history request may have won the race.
            if let Some(list) = self.cache.messages.get(&cid)
                && list.binary_search_by_key(&m.id, |x| x.id).is_ok()
            {
                continue;
            }
            #[cfg(feature = "e2ee")]
            let m = {
                let mut m = m;
                self.e2ee_decrypt(&mut m);
                m
            };
            self.cache.put_message(m.clone());
            self.dirty = true;
            if let Some(OutboxEvent::Sent { nonce, message }) =
                self.outbox.on_gateway_message(&m, self.cache.me_id())
            {
                self.updates
                    .push(upd(update::Kind::PendingSent(api::PendingMessageSent {
                        nonce,
                        message: Some(*message),
                    })));
            } else {
                messages.push(m);
            }
        }
        // A short forward page means we reached the end, not the beginning.
        if reached_start {
            self.cache.reached_start.insert(cid, true);
        }
        if !messages.is_empty() || reached_start {
            self.updates.push(upd(update::Kind::History(api::History {
                channel_id: cid,
                messages,
                reached_start,
            })));
        }
        if full && gap.after != 0 && gap.after < cursor && cursor < gap.through {
            gap.after = cursor;
            gap.failures = 0;
            self.gaps.insert(cid, gap);
            self.pump_catchup(now);
        }
    }
}
