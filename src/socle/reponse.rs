//! Réponses JSON. Le corps vient le plus souvent tout fait de la base (`…::text`) : il part tel quel.

use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::json;

fn brut(statut: StatusCode, corps: String) -> Response {
    (statut, [(header::CONTENT_TYPE, "application/json; charset=utf-8")], corps).into_response()
}

/// Réponse à une lecture ou à une modification (200). `corps` : texte JSON, ou `Value`.
pub fn json(corps: impl ToString) -> Response {
    brut(StatusCode::OK, corps.to_string())
}

/// Réponse à une création (201).
pub fn cree(corps: impl ToString) -> Response {
    brut(StatusCode::CREATED, corps.to_string())
}

/// C'est fait, rien d'autre à rendre : `{"ok": true}`.
pub fn fait() -> Response {
    json(json!({ "ok": true }))
}
