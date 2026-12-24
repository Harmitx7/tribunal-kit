pub const unsafe fn const_unsafe_calc() -> usize {
    1
}

pub const fn const_safe_calc() -> usize {
    2
}

pub static mut GLOBAL_MUT: usize = 0;

pub fn normal_rust_fn() -> usize {
    3
}
