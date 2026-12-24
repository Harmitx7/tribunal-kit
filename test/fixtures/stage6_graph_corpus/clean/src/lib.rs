use serde::Serialize;
pub mod rs_sub;
use crate::rs_sub::RsHelper;

pub struct AppState;

pub fn start_rust_app() -> RsHelper {
    let _msg = "use fake::Module; fn not_a_fn() {}";
    RsHelper
}
