//! In-memory fakes for `AccountStore` and `EventEraser`.

use std::sync::Mutex;

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use pixelfree_server::geo::GeoLevel;
use pixelfree_server::store::*;
use serde_json::Value;
use uuid::Uuid;

/// (token_hash, user_id, expires_at)
pub type SessionRow = (Vec<u8>, Uuid, DateTime<Utc>);

/// In-memory accounts, sessions, memberships, settings and audit log.
#[derive(Default)]
pub struct FakeAccounts {
    pub users: Mutex<Vec<(User, String)>>,
    /// (token_hash, user_id, expires_at)
    pub sessions: Mutex<Vec<SessionRow>>,
    /// (project, user, role)
    pub members: Mutex<Vec<(Uuid, Uuid, Role)>>,
    pub retention: Mutex<Vec<(Uuid, u32)>>,
    /// Explicit geo levels (absent = default `region`).
    pub geo: Mutex<Vec<(Uuid, GeoLevel)>>,
    /// (project, entry), in insertion order.
    pub audit: Mutex<Vec<(Option<Uuid>, AuditEntry)>>,
}

impl FakeAccounts {
    fn user_by_id(&self, id: Uuid) -> Option<User> {
        self.users
            .lock()
            .unwrap()
            .iter()
            .find(|(u, _)| u.id == id)
            .map(|(u, _)| u.clone())
    }

    fn change(&self, project: Uuid, user: Uuid, new: Option<Role>) -> MemberChange {
        let mut m = self.members.lock().unwrap();
        let current = m
            .iter()
            .find(|(p, u, _)| *p == project && *u == user)
            .map(|(_, _, r)| *r);
        let others = m
            .iter()
            .filter(|(p, u, r)| *p == project && *u != user && *r == Role::Owner)
            .count();
        if new.is_none() && current.is_none() {
            return MemberChange::NotFound;
        }
        if current == Some(Role::Owner) && new != Some(Role::Owner) && others == 0 {
            return MemberChange::LastOwner;
        }
        m.retain(|(p, u, _)| !(*p == project && *u == user));
        if let Some(r) = new {
            m.push((project, user, r));
        }
        MemberChange::Done
    }

    pub fn actions(&self) -> Vec<(Option<Uuid>, String, String)> {
        self.audit
            .lock()
            .unwrap()
            .iter()
            .map(|(p, e)| (*p, e.actor.clone(), e.action.clone()))
            .collect()
    }
}

#[async_trait]
impl AccountStore for FakeAccounts {
    async fn create_user(
        &self,
        email: &str,
        hash: &str,
        is_admin: bool,
    ) -> StoreResult<Option<User>> {
        let mut users = self.users.lock().unwrap();
        let email = email.to_lowercase();
        if users.iter().any(|(u, _)| u.email == email) {
            return Ok(None);
        }
        let u = User {
            id: Uuid::new_v4(),
            email,
            is_admin,
        };
        users.push((u.clone(), hash.into()));
        Ok(Some(u))
    }
    async fn user_by_email(&self, email: &str) -> StoreResult<Option<(User, String)>> {
        let email = email.to_lowercase();
        Ok(self
            .users
            .lock()
            .unwrap()
            .iter()
            .find(|(u, _)| u.email == email)
            .cloned())
    }
    async fn create_session(&self, h: &[u8], user: Uuid, exp: DateTime<Utc>) -> StoreResult<()> {
        self.sessions.lock().unwrap().push((h.to_vec(), user, exp));
        Ok(())
    }
    async fn session_user(&self, h: &[u8]) -> StoreResult<Option<User>> {
        let uid = self
            .sessions
            .lock()
            .unwrap()
            .iter()
            .find(|(t, _, exp)| t == h && *exp > Utc::now())
            .map(|(_, u, _)| *u);
        Ok(uid.and_then(|u| self.user_by_id(u)))
    }
    async fn delete_session(&self, h: &[u8]) -> StoreResult<()> {
        self.sessions.lock().unwrap().retain(|(t, _, _)| t != h);
        Ok(())
    }
    async fn delete_expired_sessions(&self) -> StoreResult<u64> {
        let mut s = self.sessions.lock().unwrap();
        let before = s.len();
        s.retain(|(_, _, exp)| *exp > Utc::now());
        Ok((before - s.len()) as u64)
    }
    async fn memberships(&self, user: Uuid) -> StoreResult<Vec<(Uuid, Role)>> {
        Ok(self
            .members
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, u, _)| *u == user)
            .map(|(p, _, r)| (*p, *r))
            .collect())
    }
    async fn membership(&self, user: Uuid, project: Uuid) -> StoreResult<Option<Role>> {
        Ok(self
            .members
            .lock()
            .unwrap()
            .iter()
            .find(|(p, u, _)| *u == user && *p == project)
            .map(|(_, _, r)| *r))
    }
    async fn members(&self, project: Uuid) -> StoreResult<Vec<Member>> {
        let m: Vec<_> = self.members.lock().unwrap().clone();
        Ok(m.into_iter()
            .filter(|(p, _, _)| *p == project)
            .filter_map(|(_, u, role)| {
                self.user_by_id(u).map(|user| Member {
                    user_id: u,
                    email: user.email,
                    role,
                })
            })
            .collect())
    }
    async fn set_member(&self, project: Uuid, user: Uuid, role: Role) -> StoreResult<MemberChange> {
        Ok(self.change(project, user, Some(role)))
    }
    async fn remove_member(&self, project: Uuid, user: Uuid) -> StoreResult<MemberChange> {
        Ok(self.change(project, user, None))
    }
    async fn retention_days(&self, project: Uuid) -> StoreResult<Option<u32>> {
        Ok(self
            .retention
            .lock()
            .unwrap()
            .iter()
            .find(|(p, _)| *p == project)
            .map(|(_, d)| *d))
    }
    async fn set_retention_days(&self, project: Uuid, days: Option<u32>) -> StoreResult<()> {
        let mut r = self.retention.lock().unwrap();
        r.retain(|(p, _)| *p != project);
        if let Some(d) = days {
            r.push((project, d));
        }
        Ok(())
    }
    async fn retention_projects(&self) -> StoreResult<Vec<(Uuid, u32)>> {
        Ok(self.retention.lock().unwrap().clone())
    }
    async fn geo_level(&self, project: Uuid) -> StoreResult<Option<GeoLevel>> {
        Ok(Some(
            self.geo
                .lock()
                .unwrap()
                .iter()
                .find(|(p, _)| *p == project)
                .map_or(GeoLevel::Region, |(_, l)| *l),
        ))
    }
    async fn set_geo_level(&self, project: Uuid, level: GeoLevel) -> StoreResult<()> {
        let mut g = self.geo.lock().unwrap();
        g.retain(|(p, _)| *p != project);
        g.push((project, level));
        Ok(())
    }
    async fn audit(
        &self,
        project: Option<Uuid>,
        actor: &str,
        action: &str,
        details: Value,
    ) -> StoreResult<()> {
        self.audit.lock().unwrap().push((
            project,
            AuditEntry {
                at: Utc::now(),
                actor: actor.into(),
                action: action.into(),
                details,
            },
        ));
        Ok(())
    }
    async fn audit_log(&self, project: Uuid, limit: u32) -> StoreResult<Vec<AuditEntry>> {
        Ok(self
            .audit
            .lock()
            .unwrap()
            .iter()
            .rev()
            .filter(|(p, _)| *p == Some(project))
            .take(limit as usize)
            .map(|(_, e)| e.clone())
            .collect())
    }
}

/// Records deletions. `counts`: matching events per (project, anon id);
/// `old`: events older than the retention per project.
#[derive(Default)]
pub struct FakeEraser {
    pub counts: Mutex<Vec<(Uuid, Uuid, u64)>>,
    pub old: Mutex<Vec<(Uuid, u64)>>,
    /// ("anon" | "older", project, anon id or days)
    pub deletes: Mutex<Vec<(String, Uuid, String)>>,
}

#[async_trait]
impl EventEraser for FakeEraser {
    async fn count_anon_events(&self, p: Uuid, a: Uuid) -> StoreResult<u64> {
        Ok(self
            .counts
            .lock()
            .unwrap()
            .iter()
            .find(|(pp, aa, _)| *pp == p && *aa == a)
            .map_or(0, |(_, _, n)| *n))
    }
    async fn delete_anon_events(&self, p: Uuid, a: Uuid) -> StoreResult<()> {
        self.deletes
            .lock()
            .unwrap()
            .push(("anon".into(), p, a.to_string()));
        Ok(())
    }
    async fn count_older_than(&self, p: Uuid, _days: u32) -> StoreResult<u64> {
        Ok(self
            .old
            .lock()
            .unwrap()
            .iter()
            .find(|(pp, _)| *pp == p)
            .map_or(0, |(_, n)| *n))
    }
    async fn delete_older_than(&self, p: Uuid, days: u32) -> StoreResult<()> {
        self.deletes
            .lock()
            .unwrap()
            .push(("older".into(), p, days.to_string()));
        Ok(())
    }
}
