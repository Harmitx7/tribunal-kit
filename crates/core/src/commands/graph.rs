use anyhow::{bail, Context, Result};
use ignore::WalkBuilder;
use oxc_allocator::Allocator;
use oxc_ast::ast::*;
use oxc_parser::Parser;
use oxc_span::SourceType;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use crate::commands::ownership_lock::write_file_atomic;
use crate::commands::security::{assert_within_root, strip_verbatim_prefix};

const MAX_AST_DEPTH: usize = 512;
const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;
const MAX_CYCLES: usize = 512;
const MAX_CYCLE_STEPS_PER_START: usize = 10_000;

const EXCLUDED_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    ".next",
    "dist",
    "build",
    "coverage",
    ".agent",
    ".agents",
    ".tribunal",
    "archify",
    "artifacts",
    "target",
    "__pycache__",
];

const JS_TS_EXTS: &[&str] = &["js", "jsx", "ts", "tsx", "mjs", "cjs", "mts", "cts"];

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct ResolvedImport {
    pub specifier: String,
    pub target: Option<String>,
    pub status: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct GraphEdge {
    pub from: String,
    pub to: Option<String>,
    pub specifier: String,
    pub kind: String,
    pub resolved: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct GraphDiagnostic {
    pub file_path: String,
    pub message: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct GraphNode {
    pub file_path: String,
    #[serde(default)]
    pub language: String,
    pub imports: Vec<String>,
    pub exports: Vec<String>,
    pub functions: Vec<String>,
    #[serde(default)]
    pub resolved_imports: Vec<ResolvedImport>,
    #[serde(default)]
    pub parse_errors: Vec<String>,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct SemanticGraph {
    pub nodes: Vec<GraphNode>,
    #[serde(default)]
    pub edges: Vec<GraphEdge>,
    #[serde(default)]
    pub cycles: Vec<Vec<String>>,
    #[serde(default)]
    pub diagnostics: Vec<GraphDiagnostic>,
}

#[derive(Default, Clone)]
struct TsConfig {
    config_dir_rel: String,
    base_url_rel: Option<String>,
    paths_dir_rel: String,
    paths: Vec<(String, Vec<String>)>,
}

struct ExtractedRaw {
    language: String,
    imports: Vec<String>,
    exports: Vec<String>,
    functions: Vec<String>,
    parse_errors: Vec<String>,
}

fn cmp_utf16(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

fn strip_utf8_bom(s: &str) -> &str {
    s.strip_prefix('\u{FEFF}').unwrap_or(s)
}

fn is_windows_reserved_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn record_python_from_items(dots: &str, items_part: &str, imports: &mut BTreeSet<String>) {
    let normalized = items_part.replace(['(', ')'], ",");
    for raw_item in normalized.split(',') {
        let tok = raw_item.split_whitespace().next().unwrap_or("");
        if tok == "*" {
            imports.insert(dots.to_string());
        } else if !tok.is_empty()
            && is_ident_start(tok.as_bytes()[0])
            && tok.bytes().all(is_ident_char)
        {
            imports.insert(format!("{dots}{tok}"));
        }
    }
}

fn find_py_import_kw(s: &str) -> Option<(usize, usize)> {
    let bytes = s.as_bytes();
    let needle = b"import";
    let mut i = 0;
    while i + needle.len() <= bytes.len() {
        if &bytes[i..i + needle.len()] == needle {
            let before_ok = i > 0 && bytes[i - 1].is_ascii_whitespace();
            let after_idx = i + needle.len();
            let after_ok = after_idx < bytes.len()
                && (bytes[after_idx].is_ascii_whitespace() || bytes[after_idx] == b'(');
            if before_ok && after_ok {
                return Some((i, needle.len()));
            }
        }
        i += 1;
    }
    None
}

fn is_supported_ext(ext: &str) -> bool {
    matches!(
        ext,
        "js" | "jsx" | "ts" | "tsx" | "mjs" | "cjs" | "mts" | "cts" | "py" | "rs" | "go"
    )
}

fn is_js_ts_ext(ext: &str) -> bool {
    JS_TS_EXTS.contains(&ext)
}

fn normalize_posix_str(s: &str) -> String {
    s.replace('\\', "/")
}

fn posix_normalize(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let is_abs = normalized.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for seg in normalized.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            if let Some(&last) = parts.last() {
                if last != ".." {
                    parts.pop();
                    continue;
                }
            }
            if !is_abs {
                parts.push("..");
            }
        } else {
            parts.push(seg);
        }
    }
    if is_abs {
        format!("/{}", parts.join("/"))
    } else if parts.is_empty() {
        ".".to_string()
    } else {
        parts.join("/")
    }
}

fn posix_dirname(rel_path: &str) -> String {
    match rel_path.rfind('/') {
        Some(idx) if idx > 0 => rel_path[..idx].to_string(),
        Some(_) => "".to_string(),
        None => "".to_string(),
    }
}

fn posix_join(base: &str, rel: &str) -> String {
    if base.is_empty() || base == "." {
        posix_normalize(rel)
    } else {
        posix_normalize(&format!("{base}/{rel}"))
    }
}

fn is_rel_contained(norm: &str) -> bool {
    !norm.is_empty() && norm != ".." && !norm.starts_with("../") && !norm.starts_with('/')
}

fn rel_posix_from_root(canonical_root: &Path, path: &Path) -> Option<String> {
    let stripped = strip_verbatim_prefix(path);
    if let Ok(rel) = stripped.strip_prefix(canonical_root) {
        return Some(normalize_posix_str(&rel.to_string_lossy()));
    }
    #[cfg(windows)]
    {
        let root_str = canonical_root
            .to_string_lossy()
            .replace('\\', "/")
            .trim_end_matches('/')
            .to_string();
        let path_str = stripped.to_string_lossy().replace('\\', "/");
        let root_lower = root_str.to_lowercase();
        let path_lower = path_str.to_lowercase();
        if path_lower.starts_with(&format!("{root_lower}/")) {
            return Some(path_str[root_str.len() + 1..].to_string());
        }
    }
    None
}

// ── JS/TS AST Extraction via oxc_parser ──────────────────────────────────────

struct JsAstCollector {
    imports: BTreeSet<String>,
    exports: BTreeSet<String>,
    functions: BTreeSet<String>,
}

impl JsAstCollector {
    fn new() -> Self {
        Self {
            imports: BTreeSet::new(),
            exports: BTreeSet::new(),
            functions: BTreeSet::new(),
        }
    }

    fn unwrap_expr<'a>(&self, mut expr: &'a Expression<'a>) -> &'a Expression<'a> {
        loop {
            match expr {
                Expression::ParenthesizedExpression(p) => expr = &p.expression,
                Expression::TSAsExpression(p) => expr = &p.expression,
                Expression::TSSatisfiesExpression(p) => expr = &p.expression,
                Expression::TSTypeAssertion(p) => expr = &p.expression,
                Expression::TSNonNullExpression(p) => expr = &p.expression,
                Expression::TSInstantiationExpression(p) => expr = &p.expression,
                _ => return expr,
            }
        }
    }

    fn extract_string_value(&self, expr: &Expression<'_>) -> Option<String> {
        match self.unwrap_expr(expr) {
            Expression::StringLiteral(s) => Some(s.value.to_string()),
            Expression::TemplateLiteral(t) if t.is_no_substitution_template() => {
                t.quasi().map(|q| q.to_string())
            }
            _ => None,
        }
    }

    fn extract_binding_names(pat: &BindingPattern<'_>, out: &mut BTreeSet<String>) {
        match &pat.kind {
            BindingPatternKind::BindingIdentifier(id) => {
                out.insert(id.name.to_string());
            }
            BindingPatternKind::ObjectPattern(obj) => {
                for prop in &obj.properties {
                    Self::extract_binding_names(&prop.value, out);
                }
                if let Some(rest) = &obj.rest {
                    Self::extract_binding_names(&rest.argument, out);
                }
            }
            BindingPatternKind::ArrayPattern(arr) => {
                for p in arr.elements.iter().flatten() {
                    Self::extract_binding_names(p, out);
                }
                if let Some(rest) = &arr.rest {
                    Self::extract_binding_names(&rest.argument, out);
                }
            }
            BindingPatternKind::AssignmentPattern(assign) => {
                Self::extract_binding_names(&assign.left, out);
            }
        }
    }

    fn walk_binding_pattern(&mut self, pat: &BindingPattern<'_>, depth: usize) {
        if depth > MAX_AST_DEPTH {
            return;
        }
        match &pat.kind {
            BindingPatternKind::BindingIdentifier(_) => {}
            BindingPatternKind::ObjectPattern(obj) => {
                for prop in &obj.properties {
                    if prop.computed {
                        if let Some(e) = prop.key.as_expression() {
                            self.walk_expression(e, depth + 1);
                        }
                    }
                    self.walk_binding_pattern(&prop.value, depth + 1);
                }
                if let Some(rest) = &obj.rest {
                    self.walk_binding_pattern(&rest.argument, depth + 1);
                }
            }
            BindingPatternKind::ArrayPattern(arr) => {
                for p in arr.elements.iter().flatten() {
                    self.walk_binding_pattern(p, depth + 1);
                }
                if let Some(rest) = &arr.rest {
                    self.walk_binding_pattern(&rest.argument, depth + 1);
                }
            }
            BindingPatternKind::AssignmentPattern(assign) => {
                self.walk_binding_pattern(&assign.left, depth + 1);
                self.walk_expression(&assign.right, depth + 1);
            }
        }
        if let Some(ty) = &pat.type_annotation {
            self.walk_ts_type(&ty.type_annotation, depth + 1);
        }
    }

    fn walk_program(&mut self, program: &Program<'_>) {
        for stmt in &program.body {
            self.walk_statement(stmt, 0);
        }
    }

    fn walk_statement(&mut self, stmt: &Statement<'_>, depth: usize) {
        if depth > MAX_AST_DEPTH {
            return;
        }
        match stmt {
            Statement::BlockStatement(b) => {
                for s in &b.body {
                    self.walk_statement(s, depth + 1);
                }
            }
            Statement::ExpressionStatement(e) => {
                self.walk_expression(&e.expression, depth + 1);
            }
            Statement::IfStatement(i) => {
                self.walk_expression(&i.test, depth + 1);
                self.walk_statement(&i.consequent, depth + 1);
                if let Some(alt) = &i.alternate {
                    self.walk_statement(alt, depth + 1);
                }
            }
            Statement::DoWhileStatement(d) => {
                self.walk_statement(&d.body, depth + 1);
                self.walk_expression(&d.test, depth + 1);
            }
            Statement::WhileStatement(w) => {
                self.walk_expression(&w.test, depth + 1);
                self.walk_statement(&w.body, depth + 1);
            }
            Statement::ForStatement(f) => {
                if let Some(init) = &f.init {
                    match init {
                        ForStatementInit::VariableDeclaration(v) => {
                            self.walk_variable_decl(v, false, depth + 1);
                        }
                        ForStatementInit::UsingDeclaration(u) => {
                            for d in &u.declarations {
                                self.walk_declarator(d, false, depth + 1);
                            }
                        }
                        other => {
                            if let Some(e) = other.as_expression() {
                                self.walk_expression(e, depth + 1);
                            }
                        }
                    }
                }
                if let Some(test) = &f.test {
                    self.walk_expression(test, depth + 1);
                }
                if let Some(update) = &f.update {
                    self.walk_expression(update, depth + 1);
                }
                self.walk_statement(&f.body, depth + 1);
            }
            Statement::ForInStatement(f) => {
                self.walk_for_left(&f.left, depth + 1);
                self.walk_expression(&f.right, depth + 1);
                self.walk_statement(&f.body, depth + 1);
            }
            Statement::ForOfStatement(f) => {
                self.walk_for_left(&f.left, depth + 1);
                self.walk_expression(&f.right, depth + 1);
                self.walk_statement(&f.body, depth + 1);
            }
            Statement::ReturnStatement(r) => {
                if let Some(arg) = &r.argument {
                    self.walk_expression(arg, depth + 1);
                }
            }
            Statement::SwitchStatement(s) => {
                self.walk_expression(&s.discriminant, depth + 1);
                for case in &s.cases {
                    if let Some(t) = &case.test {
                        self.walk_expression(t, depth + 1);
                    }
                    for cs in &case.consequent {
                        self.walk_statement(cs, depth + 1);
                    }
                }
            }
            Statement::LabeledStatement(l) => {
                self.walk_statement(&l.body, depth + 1);
            }
            Statement::ThrowStatement(t) => {
                self.walk_expression(&t.argument, depth + 1);
            }
            Statement::TryStatement(t) => {
                for s in &t.block.body {
                    self.walk_statement(s, depth + 1);
                }
                if let Some(handler) = &t.handler {
                    if let Some(param) = &handler.param {
                        self.walk_binding_pattern(&param.pattern, depth + 1);
                    }
                    for s in &handler.body.body {
                        self.walk_statement(s, depth + 1);
                    }
                }
                if let Some(fin) = &t.finalizer {
                    for s in &fin.body {
                        self.walk_statement(s, depth + 1);
                    }
                }
            }
            Statement::WithStatement(w) => {
                self.walk_expression(&w.object, depth + 1);
                self.walk_statement(&w.body, depth + 1);
            }
            Statement::BreakStatement(_)
            | Statement::ContinueStatement(_)
            | Statement::DebuggerStatement(_)
            | Statement::EmptyStatement(_) => {}
            other => {
                if let Some(decl) = other.as_declaration() {
                    self.walk_declaration(decl, false, depth + 1);
                } else if let Some(mod_decl) = other.as_module_declaration() {
                    self.walk_module_declaration(mod_decl, depth + 1);
                }
            }
        }
    }

    fn walk_for_left(&mut self, left: &ForStatementLeft<'_>, depth: usize) {
        match left {
            ForStatementLeft::VariableDeclaration(v) => {
                self.walk_variable_decl(v, false, depth + 1);
            }
            ForStatementLeft::UsingDeclaration(u) => {
                for d in &u.declarations {
                    self.walk_declarator(d, false, depth + 1);
                }
            }
            other => {
                if let Some(target) = other.as_assignment_target() {
                    self.walk_assignment_target(target, depth + 1);
                }
            }
        }
    }

    fn walk_declaration(&mut self, decl: &Declaration<'_>, is_export: bool, depth: usize) {
        if depth > MAX_AST_DEPTH {
            return;
        }
        match decl {
            Declaration::VariableDeclaration(v) => {
                self.walk_variable_decl(v, is_export, depth + 1);
            }
            Declaration::FunctionDeclaration(f) => {
                if is_export {
                    if let Some(id) = &f.id {
                        self.exports.insert(id.name.to_string());
                    }
                }
                self.walk_function(f, depth + 1);
            }
            Declaration::ClassDeclaration(c) => {
                if is_export {
                    if let Some(id) = &c.id {
                        self.exports.insert(id.name.to_string());
                    }
                }
                self.walk_class(c, depth + 1);
            }
            Declaration::UsingDeclaration(u) => {
                for d in &u.declarations {
                    self.walk_declarator(d, is_export, depth + 1);
                }
            }
            Declaration::TSTypeAliasDeclaration(t) => {
                if is_export {
                    self.exports.insert(t.id.name.to_string());
                }
                self.walk_ts_type(&t.type_annotation, depth + 1);
            }
            Declaration::TSInterfaceDeclaration(i) => {
                if is_export {
                    self.exports.insert(i.id.name.to_string());
                }
                self.walk_ts_interface(i, depth + 1);
            }
            Declaration::TSEnumDeclaration(e) => {
                if is_export {
                    self.exports.insert(e.id.name.to_string());
                }
                for m in &e.members {
                    if let Some(init) = &m.initializer {
                        self.walk_expression(init, depth + 1);
                    }
                }
            }
            Declaration::TSModuleDeclaration(m) => {
                if is_export {
                    self.exports.insert(m.id.name().to_string());
                }
                self.walk_ts_module(m, depth + 1);
            }
            Declaration::TSImportEqualsDeclaration(imp) => {
                if is_export {
                    self.exports.insert(imp.id.name.to_string());
                }
                if let TSModuleReference::ExternalModuleReference(ext) = &imp.module_reference {
                    self.imports.insert(ext.expression.value.to_string());
                }
            }
        }
    }

    fn walk_module_declaration(&mut self, mod_decl: &ModuleDeclaration<'_>, depth: usize) {
        if depth > MAX_AST_DEPTH {
            return;
        }
        match mod_decl {
            ModuleDeclaration::ImportDeclaration(imp) => {
                self.imports.insert(imp.source.value.to_string());
            }
            ModuleDeclaration::ExportNamedDeclaration(exp) => {
                if let Some(src) = &exp.source {
                    self.imports.insert(src.value.to_string());
                }
                for spec in &exp.specifiers {
                    self.exports.insert(spec.exported.name().to_string());
                }
                if let Some(decl) = &exp.declaration {
                    self.walk_declaration(decl, true, depth + 1);
                }
            }
            ModuleDeclaration::ExportAllDeclaration(exp) => {
                self.imports.insert(exp.source.value.to_string());
                if let Some(exported) = &exp.exported {
                    self.exports.insert(exported.name().to_string());
                } else {
                    self.exports.insert("*".to_string());
                }
            }
            ModuleDeclaration::ExportDefaultDeclaration(exp) => match &exp.declaration {
                ExportDefaultDeclarationKind::FunctionDeclaration(f) => {
                    if let Some(id) = &f.id {
                        self.exports.insert(id.name.to_string());
                    } else {
                        self.exports.insert("default".to_string());
                    }
                    self.walk_function(f, depth + 1);
                }
                ExportDefaultDeclarationKind::ClassDeclaration(c) => {
                    if let Some(id) = &c.id {
                        self.exports.insert(id.name.to_string());
                    } else {
                        self.exports.insert("default".to_string());
                    }
                    self.walk_class(c, depth + 1);
                }
                ExportDefaultDeclarationKind::TSInterfaceDeclaration(i) => {
                    self.exports.insert(i.id.name.to_string());
                    self.walk_ts_interface(i, depth + 1);
                }
                ExportDefaultDeclarationKind::TSEnumDeclaration(e) => {
                    self.exports.insert(e.id.name.to_string());
                    for m in &e.members {
                        if let Some(init) = &m.initializer {
                            self.walk_expression(init, depth + 1);
                        }
                    }
                }
                other => {
                    if let Some(expr) = other.as_expression() {
                        match self.unwrap_expr(expr) {
                            Expression::Identifier(id) => {
                                self.exports.insert(id.name.to_string());
                            }
                            Expression::FunctionExpression(f) => {
                                if let Some(id) = &f.id {
                                    self.exports.insert(id.name.to_string());
                                } else {
                                    self.exports.insert("default".to_string());
                                }
                            }
                            Expression::ClassExpression(c) => {
                                if let Some(id) = &c.id {
                                    self.exports.insert(id.name.to_string());
                                } else {
                                    self.exports.insert("default".to_string());
                                }
                            }
                            _ => {
                                self.exports.insert("default".to_string());
                            }
                        }
                        self.walk_expression(expr, depth + 1);
                    }
                }
            },
            ModuleDeclaration::TSExportAssignment(exp) => {
                match self.unwrap_expr(&exp.expression) {
                    Expression::Identifier(id) => {
                        self.exports.insert(id.name.to_string());
                    }
                    _ => {
                        self.exports.insert("default".to_string());
                    }
                }
                self.walk_expression(&exp.expression, depth + 1);
            }
            ModuleDeclaration::TSNamespaceExportDeclaration(ns) => {
                self.exports.insert(ns.id.name.to_string());
            }
        }
    }

    fn walk_variable_decl(&mut self, var: &VariableDeclaration<'_>, is_export: bool, depth: usize) {
        for decl in &var.declarations {
            self.walk_declarator(decl, is_export, depth + 1);
        }
    }

    fn walk_declarator(&mut self, decl: &VariableDeclarator<'_>, is_export: bool, depth: usize) {
        if is_export {
            Self::extract_binding_names(&decl.id, &mut self.exports);
        }
        self.walk_binding_pattern(&decl.id, depth + 1);
        if let Some(init) = &decl.init {
            if matches!(
                self.unwrap_expr(init),
                Expression::ArrowFunctionExpression(_) | Expression::FunctionExpression(_)
            ) {
                if let BindingPatternKind::BindingIdentifier(id) = &decl.id.kind {
                    self.functions.insert(id.name.to_string());
                }
            }
            self.walk_expression(init, depth + 1);
        }
    }

    fn walk_function(&mut self, func: &Function<'_>, depth: usize) {
        if depth > MAX_AST_DEPTH {
            return;
        }
        if func.body.is_some() {
            if let Some(id) = &func.id {
                self.functions.insert(id.name.to_string());
            }
        }
        for param in &func.params.items {
            self.walk_binding_pattern(&param.pattern, depth + 1);
        }
        if let Some(rest) = &func.params.rest {
            self.walk_binding_pattern(&rest.argument, depth + 1);
        }
        if let Some(ret_ty) = &func.return_type {
            self.walk_ts_type(&ret_ty.type_annotation, depth + 1);
        }
        if let Some(body) = &func.body {
            for stmt in &body.statements {
                self.walk_statement(stmt, depth + 1);
            }
        }
    }

    fn walk_arrow_function(&mut self, arrow: &ArrowFunctionExpression<'_>, depth: usize) {
        if depth > MAX_AST_DEPTH {
            return;
        }
        for param in &arrow.params.items {
            self.walk_binding_pattern(&param.pattern, depth + 1);
        }
        if let Some(rest) = &arrow.params.rest {
            self.walk_binding_pattern(&rest.argument, depth + 1);
        }
        if let Some(ret_ty) = &arrow.return_type {
            self.walk_ts_type(&ret_ty.type_annotation, depth + 1);
        }
        for stmt in &arrow.body.statements {
            self.walk_statement(stmt, depth + 1);
        }
    }

    fn walk_class(&mut self, cls: &Class<'_>, depth: usize) {
        if depth > MAX_AST_DEPTH {
            return;
        }
        for dec in &cls.decorators {
            self.walk_expression(&dec.expression, depth + 1);
        }
        if let Some(sup) = &cls.super_class {
            self.walk_expression(sup, depth + 1);
        }
        for elem in &cls.body.body {
            match elem {
                ClassElement::StaticBlock(sb) => {
                    for s in &sb.body {
                        self.walk_statement(s, depth + 1);
                    }
                }
                ClassElement::MethodDefinition(m) => {
                    for dec in &m.decorators {
                        self.walk_expression(&dec.expression, depth + 1);
                    }
                    if m.computed {
                        if let Some(e) = m.key.as_expression() {
                            self.walk_expression(e, depth + 1);
                        }
                    }
                    // Walk method body without treating class method name as top-level free function
                    for param in &m.value.params.items {
                        self.walk_binding_pattern(&param.pattern, depth + 1);
                    }
                    if let Some(rest) = &m.value.params.rest {
                        self.walk_binding_pattern(&rest.argument, depth + 1);
                    }
                    if let Some(body) = &m.value.body {
                        for s in &body.statements {
                            self.walk_statement(s, depth + 1);
                        }
                    }
                }
                ClassElement::PropertyDefinition(p) => {
                    for dec in &p.decorators {
                        self.walk_expression(&dec.expression, depth + 1);
                    }
                    if p.computed {
                        if let Some(e) = p.key.as_expression() {
                            self.walk_expression(e, depth + 1);
                        }
                    }
                    if let Some(val) = &p.value {
                        self.walk_expression(val, depth + 1);
                    }
                    if let Some(ty) = &p.type_annotation {
                        self.walk_ts_type(&ty.type_annotation, depth + 1);
                    }
                }
                ClassElement::AccessorProperty(a) => {
                    for dec in &a.decorators {
                        self.walk_expression(&dec.expression, depth + 1);
                    }
                    if a.computed {
                        if let Some(e) = a.key.as_expression() {
                            self.walk_expression(e, depth + 1);
                        }
                    }
                    if let Some(val) = &a.value {
                        self.walk_expression(val, depth + 1);
                    }
                }
                ClassElement::TSIndexSignature(idx) => {
                    self.walk_ts_type(&idx.type_annotation.type_annotation, depth + 1);
                }
            }
        }
    }

    fn walk_ts_interface(&mut self, iface: &TSInterfaceDeclaration<'_>, depth: usize) {
        if depth > MAX_AST_DEPTH {
            return;
        }
        if let Some(extends) = &iface.extends {
            for ext in extends {
                self.walk_expression(&ext.expression, depth + 1);
            }
        }
        for sig in &iface.body.body {
            self.walk_ts_signature(sig, depth + 1);
        }
    }

    fn walk_ts_signature(&mut self, sig: &TSSignature<'_>, depth: usize) {
        match sig {
            TSSignature::TSIndexSignature(idx) => {
                self.walk_ts_type(&idx.type_annotation.type_annotation, depth + 1);
            }
            TSSignature::TSPropertySignature(prop) => {
                if let Some(ty) = &prop.type_annotation {
                    self.walk_ts_type(&ty.type_annotation, depth + 1);
                }
            }
            TSSignature::TSCallSignatureDeclaration(call) => {
                if let Some(ty) = &call.return_type {
                    self.walk_ts_type(&ty.type_annotation, depth + 1);
                }
            }
            TSSignature::TSConstructSignatureDeclaration(ctor) => {
                if let Some(ty) = &ctor.return_type {
                    self.walk_ts_type(&ty.type_annotation, depth + 1);
                }
            }
            TSSignature::TSMethodSignature(meth) => {
                if let Some(ty) = &meth.return_type {
                    self.walk_ts_type(&ty.type_annotation, depth + 1);
                }
            }
        }
    }

    fn walk_ts_module(&mut self, m: &TSModuleDeclaration<'_>, depth: usize) {
        if depth > MAX_AST_DEPTH {
            return;
        }
        if let Some(body) = &m.body {
            match body {
                TSModuleDeclarationBody::TSModuleDeclaration(inner) => {
                    self.walk_ts_module(inner, depth + 1);
                }
                TSModuleDeclarationBody::TSModuleBlock(block) => {
                    for s in &block.body {
                        self.walk_statement(s, depth + 1);
                    }
                }
            }
        }
    }

    fn walk_ts_type(&mut self, ty: &TSType<'_>, depth: usize) {
        if depth > MAX_AST_DEPTH {
            return;
        }
        match ty {
            TSType::TSImportType(imp) => {
                if let TSType::TSLiteralType(lit) = &imp.argument {
                    if let TSLiteral::StringLiteral(s) = &lit.literal {
                        self.imports.insert(s.value.to_string());
                    }
                }
                if let Some(params) = &imp.type_parameters {
                    for p in &params.params {
                        self.walk_ts_type(p, depth + 1);
                    }
                }
            }
            TSType::TSArrayType(a) => self.walk_ts_type(&a.element_type, depth + 1),
            TSType::TSConditionalType(c) => {
                self.walk_ts_type(&c.check_type, depth + 1);
                self.walk_ts_type(&c.extends_type, depth + 1);
                self.walk_ts_type(&c.true_type, depth + 1);
                self.walk_ts_type(&c.false_type, depth + 1);
            }
            TSType::TSConstructorType(c) => {
                self.walk_ts_type(&c.return_type.type_annotation, depth + 1);
            }
            TSType::TSFunctionType(f) => {
                self.walk_ts_type(&f.return_type.type_annotation, depth + 1);
            }
            TSType::TSIndexedAccessType(i) => {
                self.walk_ts_type(&i.object_type, depth + 1);
                self.walk_ts_type(&i.index_type, depth + 1);
            }
            TSType::TSIntersectionType(i) => {
                for t in &i.types {
                    self.walk_ts_type(t, depth + 1);
                }
            }
            TSType::TSUnionType(u) => {
                for t in &u.types {
                    self.walk_ts_type(t, depth + 1);
                }
            }
            TSType::TSMappedType(m) => {
                if let Some(t) = &m.name_type {
                    self.walk_ts_type(t, depth + 1);
                }
                if let Some(t) = &m.type_annotation {
                    self.walk_ts_type(t, depth + 1);
                }
            }
            TSType::TSNamedTupleMember(m) => self.walk_ts_type(&m.element_type, depth + 1),
            TSType::TSTupleType(tup) => {
                for elem in &tup.element_types {
                    match elem {
                        TSTupleElement::TSOptionalType(o) => {
                            self.walk_ts_type(&o.type_annotation, depth + 1);
                        }
                        TSTupleElement::TSRestType(r) => {
                            self.walk_ts_type(&r.type_annotation, depth + 1);
                        }
                        other => {
                            if let Some(t) = other.as_ts_type() {
                                self.walk_ts_type(t, depth + 1);
                            }
                        }
                    }
                }
            }
            TSType::TSTypeLiteral(lit) => {
                for sig in &lit.members {
                    self.walk_ts_signature(sig, depth + 1);
                }
            }
            TSType::TSTypeOperatorType(op) => self.walk_ts_type(&op.type_annotation, depth + 1),
            TSType::TSTypeQuery(q) => {
                if let TSTypeQueryExprName::TSImportType(imp) = &q.expr_name {
                    if let TSType::TSLiteralType(lit) = &imp.argument {
                        if let TSLiteral::StringLiteral(s) = &lit.literal {
                            self.imports.insert(s.value.to_string());
                        }
                    }
                }
                if let Some(params) = &q.type_parameters {
                    for p in &params.params {
                        self.walk_ts_type(p, depth + 1);
                    }
                }
            }
            TSType::TSTypeReference(r) => {
                if let Some(params) = &r.type_parameters {
                    for p in &params.params {
                        self.walk_ts_type(p, depth + 1);
                    }
                }
            }
            TSType::JSDocNullableType(j) => self.walk_ts_type(&j.type_annotation, depth + 1),
            _ => {}
        }
    }

    fn walk_assignment_target(&mut self, target: &AssignmentTarget<'_>, depth: usize) {
        if depth > MAX_AST_DEPTH {
            return;
        }
        if let Some(simple) = target.as_simple_assignment_target() {
            if let Some(member) = simple.as_member_expression() {
                self.walk_member_expression(member, depth + 1);
            } else if let Some(inner) = simple.get_expression() {
                self.walk_expression(inner, depth + 1);
            }
        } else if let Some(pat) = target.as_assignment_target_pattern() {
            match pat {
                AssignmentTargetPattern::ArrayAssignmentTarget(arr) => {
                    for elem in arr.elements.iter().flatten() {
                        match elem {
                            AssignmentTargetMaybeDefault::AssignmentTargetWithDefault(def) => {
                                self.walk_assignment_target(&def.binding, depth + 1);
                                self.walk_expression(&def.init, depth + 1);
                            }
                            other => {
                                if let Some(t) = other.as_assignment_target() {
                                    self.walk_assignment_target(t, depth + 1);
                                }
                            }
                        }
                    }
                    if let Some(rest) = &arr.rest {
                        self.walk_assignment_target(&rest.target, depth + 1);
                    }
                }
                AssignmentTargetPattern::ObjectAssignmentTarget(obj) => {
                    for prop in &obj.properties {
                        match prop {
                            AssignmentTargetProperty::AssignmentTargetPropertyIdentifier(id) => {
                                if let Some(init) = &id.init {
                                    self.walk_expression(init, depth + 1);
                                }
                            }
                            AssignmentTargetProperty::AssignmentTargetPropertyProperty(p) => {
                                if let Some(e) = p.name.as_expression() {
                                    self.walk_expression(e, depth + 1);
                                }
                                match &p.binding {
                                    AssignmentTargetMaybeDefault::AssignmentTargetWithDefault(
                                        def,
                                    ) => {
                                        self.walk_assignment_target(&def.binding, depth + 1);
                                        self.walk_expression(&def.init, depth + 1);
                                    }
                                    other => {
                                        if let Some(t) = other.as_assignment_target() {
                                            self.walk_assignment_target(t, depth + 1);
                                        }
                                    }
                                }
                            }
                        }
                    }
                    if let Some(rest) = &obj.rest {
                        self.walk_assignment_target(&rest.target, depth + 1);
                    }
                }
            }
        }
    }

    fn walk_member_expression(&mut self, member: &MemberExpression<'_>, depth: usize) {
        match member {
            MemberExpression::ComputedMemberExpression(c) => {
                self.walk_expression(&c.object, depth + 1);
                self.walk_expression(&c.expression, depth + 1);
            }
            MemberExpression::StaticMemberExpression(s) => {
                self.walk_expression(&s.object, depth + 1);
            }
            MemberExpression::PrivateFieldExpression(p) => {
                self.walk_expression(&p.object, depth + 1);
            }
        }
    }

    fn check_cjs_assignment(&mut self, assign: &AssignmentExpression<'_>) {
        if format!("{:?}", assign.operator) != "Assign" {
            return;
        }
        let Some(simple) = assign.left.as_simple_assignment_target() else {
            return;
        };
        let Some(member) = simple.as_member_expression() else {
            return;
        };
        let Some(prop_name) = member.static_property_name() else {
            return;
        };

        let obj_expr = self.unwrap_expr(member.object());
        // module.exports = ...
        if prop_name == "exports" && obj_expr.is_specific_id("module") {
            match self.unwrap_expr(&assign.right) {
                Expression::ObjectExpression(obj) => {
                    for prop_kind in &obj.properties {
                        if let ObjectPropertyKind::ObjectProperty(prop) = prop_kind {
                            if !prop.computed || matches!(&prop.key, PropertyKey::StringLiteral(_))
                            {
                                if let Some(name) = prop.key.static_name() {
                                    self.exports.insert(name.to_string());
                                }
                            }
                        }
                    }
                }
                Expression::Identifier(id) => {
                    self.exports.insert(id.name.to_string());
                }
                Expression::FunctionExpression(f) => {
                    if let Some(id) = &f.id {
                        self.exports.insert(id.name.to_string());
                    } else {
                        self.exports.insert("default".to_string());
                    }
                }
                Expression::ClassExpression(c) => {
                    if let Some(id) = &c.id {
                        self.exports.insert(id.name.to_string());
                    } else {
                        self.exports.insert("default".to_string());
                    }
                }
                _ => {
                    self.exports.insert("default".to_string());
                }
            }
            return;
        }

        // exports.foo = ... or module.exports.foo = ...
        if obj_expr.is_specific_id("exports")
            || obj_expr.is_specific_member_access("module", "exports")
        {
            self.exports.insert(prop_name.to_string());
        }
    }

    fn walk_jsx_element(&mut self, el: &JSXElement<'_>, depth: usize) {
        if depth > MAX_AST_DEPTH {
            return;
        }
        for attr in &el.opening_element.attributes {
            match attr {
                JSXAttributeItem::Attribute(a) => {
                    if let Some(val) = &a.value {
                        match val {
                            JSXAttributeValue::ExpressionContainer(c) => {
                                if let Some(e) = c.expression.as_expression() {
                                    self.walk_expression(e, depth + 1);
                                }
                            }
                            JSXAttributeValue::Element(child_el) => {
                                self.walk_jsx_element(child_el, depth + 1);
                            }
                            JSXAttributeValue::Fragment(frag) => {
                                self.walk_jsx_fragment(frag, depth + 1);
                            }
                            JSXAttributeValue::StringLiteral(_) => {}
                        }
                    }
                }
                JSXAttributeItem::SpreadAttribute(sp) => {
                    self.walk_expression(&sp.argument, depth + 1);
                }
            }
        }
        for child in &el.children {
            self.walk_jsx_child(child, depth + 1);
        }
    }

    fn walk_jsx_fragment(&mut self, frag: &JSXFragment<'_>, depth: usize) {
        if depth > MAX_AST_DEPTH {
            return;
        }
        for child in &frag.children {
            self.walk_jsx_child(child, depth + 1);
        }
    }

    fn walk_jsx_child(&mut self, child: &JSXChild<'_>, depth: usize) {
        match child {
            JSXChild::Element(el) => self.walk_jsx_element(el, depth + 1),
            JSXChild::Fragment(fr) => self.walk_jsx_fragment(fr, depth + 1),
            JSXChild::ExpressionContainer(c) => {
                if let Some(e) = c.expression.as_expression() {
                    self.walk_expression(e, depth + 1);
                }
            }
            JSXChild::Spread(sp) => self.walk_expression(&sp.expression, depth + 1),
            JSXChild::Text(_) => {}
        }
    }

    fn walk_expression(&mut self, expr: &Expression<'_>, depth: usize) {
        if depth > MAX_AST_DEPTH {
            return;
        }
        match expr {
            Expression::ImportExpression(imp) => {
                if let Some(s) = self.extract_string_value(&imp.source) {
                    self.imports.insert(s);
                }
                self.walk_expression(&imp.source, depth + 1);
                for arg in &imp.arguments {
                    self.walk_expression(arg, depth + 1);
                }
            }
            Expression::CallExpression(call) => {
                if self.unwrap_expr(&call.callee).is_specific_id("require")
                    && call.arguments.len() == 1
                {
                    if let Some(arg_expr) = call.arguments[0].as_expression() {
                        if let Some(s) = self.extract_string_value(arg_expr) {
                            self.imports.insert(s);
                        }
                    }
                }
                self.walk_expression(&call.callee, depth + 1);
                for arg in &call.arguments {
                    match arg {
                        Argument::SpreadElement(sp) => {
                            self.walk_expression(&sp.argument, depth + 1);
                        }
                        other => {
                            if let Some(e) = other.as_expression() {
                                self.walk_expression(e, depth + 1);
                            }
                        }
                    }
                }
            }
            Expression::AssignmentExpression(assign) => {
                self.check_cjs_assignment(assign);
                self.walk_assignment_target(&assign.left, depth + 1);
                self.walk_expression(&assign.right, depth + 1);
            }
            Expression::ArrayExpression(arr) => {
                for elem in &arr.elements {
                    match elem {
                        ArrayExpressionElement::SpreadElement(sp) => {
                            self.walk_expression(&sp.argument, depth + 1);
                        }
                        ArrayExpressionElement::Elision(_) => {}
                        other => {
                            if let Some(e) = other.as_expression() {
                                self.walk_expression(e, depth + 1);
                            }
                        }
                    }
                }
            }
            Expression::ArrowFunctionExpression(arrow) => {
                self.walk_arrow_function(arrow, depth + 1);
            }
            Expression::AwaitExpression(aw) => {
                self.walk_expression(&aw.argument, depth + 1);
            }
            Expression::BinaryExpression(bin) => {
                self.walk_expression(&bin.left, depth + 1);
                self.walk_expression(&bin.right, depth + 1);
            }
            Expression::ChainExpression(chain) => match &chain.expression {
                ChainElement::CallExpression(call) => {
                    if self.unwrap_expr(&call.callee).is_specific_id("require")
                        && call.arguments.len() == 1
                    {
                        if let Some(arg_expr) = call.arguments[0].as_expression() {
                            if let Some(s) = self.extract_string_value(arg_expr) {
                                self.imports.insert(s);
                            }
                        }
                    }
                    self.walk_expression(&call.callee, depth + 1);
                    for arg in &call.arguments {
                        if let Some(e) = arg.as_expression() {
                            self.walk_expression(e, depth + 1);
                        }
                    }
                }
                other => {
                    if let Some(m) = other.as_member_expression() {
                        self.walk_member_expression(m, depth + 1);
                    }
                }
            },
            Expression::ClassExpression(cls) => {
                self.walk_class(cls, depth + 1);
            }
            Expression::ConditionalExpression(cond) => {
                self.walk_expression(&cond.test, depth + 1);
                self.walk_expression(&cond.consequent, depth + 1);
                self.walk_expression(&cond.alternate, depth + 1);
            }
            Expression::FunctionExpression(func) => {
                self.walk_function(func, depth + 1);
            }
            Expression::LogicalExpression(log) => {
                self.walk_expression(&log.left, depth + 1);
                self.walk_expression(&log.right, depth + 1);
            }
            Expression::NewExpression(new_expr) => {
                self.walk_expression(&new_expr.callee, depth + 1);
                for arg in &new_expr.arguments {
                    match arg {
                        Argument::SpreadElement(sp) => {
                            self.walk_expression(&sp.argument, depth + 1);
                        }
                        other => {
                            if let Some(e) = other.as_expression() {
                                self.walk_expression(e, depth + 1);
                            }
                        }
                    }
                }
            }
            Expression::ObjectExpression(obj) => {
                for prop_kind in &obj.properties {
                    match prop_kind {
                        ObjectPropertyKind::ObjectProperty(prop) => {
                            if prop.computed {
                                if let Some(e) = prop.key.as_expression() {
                                    self.walk_expression(e, depth + 1);
                                }
                            }
                            self.walk_expression(&prop.value, depth + 1);
                            if let Some(init) = &prop.init {
                                self.walk_expression(init, depth + 1);
                            }
                        }
                        ObjectPropertyKind::SpreadProperty(sp) => {
                            self.walk_expression(&sp.argument, depth + 1);
                        }
                    }
                }
            }
            Expression::ParenthesizedExpression(p) => {
                self.walk_expression(&p.expression, depth + 1);
            }
            Expression::SequenceExpression(seq) => {
                for e in &seq.expressions {
                    self.walk_expression(e, depth + 1);
                }
            }
            Expression::TaggedTemplateExpression(tt) => {
                self.walk_expression(&tt.tag, depth + 1);
                for e in &tt.quasi.expressions {
                    self.walk_expression(e, depth + 1);
                }
            }
            Expression::TemplateLiteral(t) => {
                for e in &t.expressions {
                    self.walk_expression(e, depth + 1);
                }
            }
            Expression::UnaryExpression(u) => {
                self.walk_expression(&u.argument, depth + 1);
            }
            Expression::UpdateExpression(u) => {
                if let Some(m) = u.argument.as_member_expression() {
                    self.walk_member_expression(m, depth + 1);
                }
            }
            Expression::YieldExpression(y) => {
                if let Some(arg) = &y.argument {
                    self.walk_expression(arg, depth + 1);
                }
            }
            Expression::PrivateInExpression(p) => {
                self.walk_expression(&p.right, depth + 1);
            }
            Expression::JSXElement(el) => self.walk_jsx_element(el, depth + 1),
            Expression::JSXFragment(fr) => self.walk_jsx_fragment(fr, depth + 1),
            Expression::TSAsExpression(ts) => {
                self.walk_expression(&ts.expression, depth + 1);
                self.walk_ts_type(&ts.type_annotation, depth + 1);
            }
            Expression::TSSatisfiesExpression(ts) => {
                self.walk_expression(&ts.expression, depth + 1);
                self.walk_ts_type(&ts.type_annotation, depth + 1);
            }
            Expression::TSTypeAssertion(ts) => {
                self.walk_expression(&ts.expression, depth + 1);
                self.walk_ts_type(&ts.type_annotation, depth + 1);
            }
            Expression::TSNonNullExpression(ts) => {
                self.walk_expression(&ts.expression, depth + 1);
            }
            Expression::TSInstantiationExpression(ts) => {
                self.walk_expression(&ts.expression, depth + 1);
            }
            Expression::ComputedMemberExpression(m) => {
                self.walk_expression(&m.object, depth + 1);
                self.walk_expression(&m.expression, depth + 1);
            }
            Expression::StaticMemberExpression(m) => {
                self.walk_expression(&m.object, depth + 1);
            }
            Expression::PrivateFieldExpression(m) => {
                self.walk_expression(&m.object, depth + 1);
            }
            _ => {}
        }
    }
}

fn recovery_can_start_regex(prev_tok: Option<(&str, bool)>) -> bool {
    match prev_tok {
        None => true,
        Some((val, is_punct)) => {
            if is_punct {
                matches!(
                    val,
                    "(" | "["
                        | "{"
                        | ","
                        | ";"
                        | ":"
                        | "?"
                        | "="
                        | "=>"
                        | "!"
                        | "~"
                        | "+"
                        | "-"
                        | "*"
                        | "/"
                        | "%"
                        | "<"
                        | ">"
                        | "&"
                        | "|"
                        | "^"
                        | "&&"
                        | "||"
                        | "??"
                        | "..."
                )
            } else {
                matches!(
                    val,
                    "return"
                        | "throw"
                        | "case"
                        | "default"
                        | "yield"
                        | "await"
                        | "typeof"
                        | "void"
                        | "delete"
                        | "in"
                        | "instanceof"
                        | "of"
                        | "else"
                        | "do"
                        | "new"
                        | "export"
                )
            }
        }
    }
}

/// Masks comments and multiline template-literal text segments into spaces while preserving line
/// boundaries and returning `(masked_line, starts_in_code)` for safe malformed-syntax recovery.
fn sanitize_js_ts_for_recovery(source_text: &str, allow_jsx: bool) -> Vec<(String, bool)> {
    let src = source_text.strip_prefix('\u{FEFF}').unwrap_or(source_text);
    let bytes = src.as_bytes();
    let n = bytes.len();
    let mut masked = String::with_capacity(n);
    let mut line_starts_in_code: Vec<bool> = vec![true];

    let mut i = 0usize;
    let mut prev_tok: Option<(String, bool)> = None;
    let mut prev_prev_is_dot = false;
    let mut template_brace_stack: Vec<usize> = Vec::new();
    let mut jsx_brace_stack: Vec<(bool, usize, String)> = Vec::new(); // (in_text, brace_depth, tag)

    if src.starts_with("#!") {
        while i < n && bytes[i] != b'\n' {
            masked.push(' ');
            i += 1;
        }
    }

    let push_line_boundary = |line_starts_in_code: &mut Vec<bool>,
                              in_block_comment: bool,
                              tmpl_stack: &[usize],
                              jsx_stack: &[(bool, usize, String)]| {
        let in_tmpl_text = tmpl_stack.last().is_some_and(|&d| d == 0);
        let in_jsx_text = jsx_stack.last().is_some_and(|(in_t, _, _)| *in_t);
        line_starts_in_code.push(!in_block_comment && !in_tmpl_text && !in_jsx_text);
    };

    while i < n {
        if let Some((true, _, _)) = jsx_brace_stack.last() {
            let b = bytes[i];
            if b == b'<' && i + 1 < n && bytes[i + 1] == b'/' {
                masked.push('<');
                masked.push('/');
                i += 2;
                while i < n && bytes[i] != b'>' {
                    let ch = src[i..].chars().next().unwrap();
                    masked.push(ch);
                    if ch == '\n' {
                        push_line_boundary(
                            &mut line_starts_in_code,
                            false,
                            &template_brace_stack,
                            &jsx_brace_stack,
                        );
                    }
                    i += ch.len_utf8();
                }
                if i < n {
                    masked.push('>');
                    i += 1;
                }
                jsx_brace_stack.pop();
                prev_prev_is_dot = false;
                prev_tok = Some(("</>".to_string(), true));
                continue;
            }
            if b == b'{' {
                if let Some(top) = jsx_brace_stack.last_mut() {
                    top.0 = false;
                    top.1 = 1;
                }
                masked.push('{');
                i += 1;
                prev_prev_is_dot = false;
                prev_tok = Some(("{".to_string(), true));
                continue;
            }
            let ch = src[i..].chars().next().unwrap();
            if ch == '\n' {
                masked.push('\n');
                push_line_boundary(
                    &mut line_starts_in_code,
                    false,
                    &template_brace_stack,
                    &jsx_brace_stack,
                );
            } else {
                masked.push(' ');
            }
            i += ch.len_utf8();
            continue;
        }

        // Continue template text when a `${...}` expression closes
        if template_brace_stack.last().is_some_and(|&d| d == 0) {
            // Check whether remaining template text segment before `${` or `` ` `` crosses a newline
            let seg_start = i;
            let mut scan = i;
            let mut has_newline = false;
            while scan < n {
                if bytes[scan] == b'\\' && scan + 1 < n {
                    if bytes[scan + 1] == b'\n' {
                        has_newline = true;
                    }
                    scan += 1 + src[scan + 1..].chars().next().map_or(1, |c| c.len_utf8());
                    continue;
                }
                if bytes[scan] == b'$' && scan + 1 < n && bytes[scan + 1] == b'{' {
                    break;
                }
                if bytes[scan] == b'`' {
                    break;
                }
                if bytes[scan] == b'\n' {
                    has_newline = true;
                }
                scan += src[scan..].chars().next().map_or(1, |c| c.len_utf8());
            }
            let unterminated = scan >= n;
            let blank_segment = has_newline || unterminated;
            while i < scan {
                let ch = src[i..].chars().next().unwrap();
                if ch == '\n' {
                    masked.push('\n');
                    push_line_boundary(
                        &mut line_starts_in_code,
                        false,
                        &template_brace_stack,
                        &jsx_brace_stack,
                    );
                } else if blank_segment {
                    masked.push(' ');
                } else {
                    masked.push(ch);
                }
                i += ch.len_utf8();
            }
            if i < n && bytes[i] == b'$' && i + 1 < n && bytes[i + 1] == b'{' {
                masked.push_str("${");
                i += 2;
                if let Some(top) = template_brace_stack.last_mut() {
                    *top = 1;
                }
                prev_prev_is_dot = false;
                prev_tok = Some(("{".to_string(), true));
                continue;
            }
            if i < n && bytes[i] == b'`' {
                masked.push('`');
                i += 1;
                template_brace_stack.pop();
                prev_prev_is_dot = false;
                prev_tok = Some(("`".to_string(), false));
                continue;
            }
            let _ = seg_start;
            continue;
        }

        let b = bytes[i];
        if b == b' ' || b == b'\t' || b == b'\r' {
            masked.push(b as char);
            i += 1;
            continue;
        }
        if b == b'\n' {
            masked.push('\n');
            i += 1;
            push_line_boundary(
                &mut line_starts_in_code,
                false,
                &template_brace_stack,
                &jsx_brace_stack,
            );
            continue;
        }
        // Line comment
        if b == b'/' && i + 1 < n && bytes[i + 1] == b'/' {
            while i < n && bytes[i] != b'\n' {
                let ch = src[i..].chars().next().unwrap();
                masked.push(' ');
                i += ch.len_utf8();
            }
            continue;
        }
        // Block comment
        if b == b'/' && i + 1 < n && bytes[i + 1] == b'*' {
            masked.push_str("  ");
            i += 2;
            while i < n {
                if bytes[i] == b'*' && i + 1 < n && bytes[i + 1] == b'/' {
                    masked.push_str("  ");
                    i += 2;
                    break;
                }
                let ch = src[i..].chars().next().unwrap();
                if ch == '\n' {
                    masked.push('\n');
                    push_line_boundary(
                        &mut line_starts_in_code,
                        true,
                        &template_brace_stack,
                        &jsx_brace_stack,
                    );
                } else {
                    masked.push(' ');
                }
                i += ch.len_utf8();
            }
            continue;
        }
        // String literal
        if b == b'\'' || b == b'"' {
            let quote = b;
            masked.push(quote as char);
            i += 1;
            while i < n {
                if bytes[i] == b'\\' && i + 1 < n {
                    let next = src[i + 1..].chars().next().unwrap();
                    masked.push('\\');
                    masked.push(next);
                    if next == '\n' {
                        push_line_boundary(
                            &mut line_starts_in_code,
                            false,
                            &template_brace_stack,
                            &jsx_brace_stack,
                        );
                    }
                    i += 1 + next.len_utf8();
                    continue;
                }
                let ch = src[i..].chars().next().unwrap();
                if bytes[i] == quote {
                    masked.push(ch);
                    i += 1;
                    break;
                }
                if bytes[i] == b'\n' {
                    masked.push('\n');
                    i += 1;
                    push_line_boundary(
                        &mut line_starts_in_code,
                        false,
                        &template_brace_stack,
                        &jsx_brace_stack,
                    );
                    break;
                }
                masked.push(ch);
                i += ch.len_utf8();
            }
            prev_prev_is_dot = false;
            prev_tok = Some(("\"\"".to_string(), false));
            continue;
        }
        // Template literal start
        if b == b'`' {
            masked.push('`');
            i += 1;
            template_brace_stack.push(0);
            continue;
        }
        // Regex literal
        let effective_prev = match &prev_tok {
            Some((v, false)) if prev_prev_is_dot => Some((v.as_str(), false)),
            Some((v, is_p)) => Some((v.as_str(), *is_p)),
            None => None,
        };
        let can_re = !prev_prev_is_dot && recovery_can_start_regex(effective_prev);
        if b == b'/' && can_re {
            masked.push('/');
            i += 1;
            let mut in_class = false;
            while i < n {
                if bytes[i] == b'\\' && i + 1 < n {
                    let next = src[i + 1..].chars().next().unwrap();
                    masked.push('\\');
                    masked.push(next);
                    i += 1 + next.len_utf8();
                    continue;
                }
                let ch = src[i..].chars().next().unwrap();
                if bytes[i] == b'[' {
                    in_class = true;
                } else if bytes[i] == b']' {
                    in_class = false;
                } else if bytes[i] == b'/' && !in_class {
                    masked.push('/');
                    i += 1;
                    break;
                } else if bytes[i] == b'\n' {
                    masked.push('\n');
                    i += 1;
                    push_line_boundary(
                        &mut line_starts_in_code,
                        false,
                        &template_brace_stack,
                        &jsx_brace_stack,
                    );
                    break;
                }
                masked.push(ch);
                i += ch.len_utf8();
            }
            while i < n && bytes[i].is_ascii_alphabetic() {
                masked.push(bytes[i] as char);
                i += 1;
            }
            prev_prev_is_dot = false;
            prev_tok = Some(("//".to_string(), false));
            continue;
        }
        // JSX tag handling in recovery scanner to avoid apostrophe issues in TSX/JSX text
        if allow_jsx {
            if let Some((false, 0, ref tag)) = jsx_brace_stack.last().cloned() {
                if b == b'/' && i + 1 < n && bytes[i + 1] == b'>' {
                    masked.push_str("/>");
                    i += 2;
                    jsx_brace_stack.pop();
                    prev_prev_is_dot = false;
                    prev_tok = Some(("/>".to_string(), true));
                    continue;
                }
                if b == b'>' {
                    masked.push('>');
                    i += 1;
                    if !tag.is_empty() && !src[i..].contains(&format!("</{tag}")) {
                        jsx_brace_stack.pop();
                    } else if let Some(top) = jsx_brace_stack.last_mut() {
                        top.0 = true;
                    }
                    prev_prev_is_dot = false;
                    prev_tok = Some((">".to_string(), true));
                    continue;
                }
            }
            if b == b'<' && can_re {
                if i + 1 < n && bytes[i + 1] == b'>' && src[i + 2..].contains("</>") {
                    jsx_brace_stack.push((true, 0, String::new()));
                    masked.push_str("<>");
                    i += 2;
                    prev_prev_is_dot = false;
                    prev_tok = Some(("<>".to_string(), true));
                    continue;
                }
                if i + 1 < n && (is_ident_start(bytes[i + 1]) || bytes[i + 1] == b'$') {
                    let mut j = i + 1;
                    while j < n
                        && (is_ident_char(bytes[j])
                            || bytes[j] == b'$'
                            || bytes[j] == b'.'
                            || bytes[j] == b':')
                    {
                        j += 1;
                    }
                    if j < n && matches!(bytes[j], b'>' | b'/' | b' ' | b'\t' | b'\r' | b'\n') {
                        let tag = &src[i + 1..j];
                        let is_ts_generic = if matches!(bytes[j], b' ' | b'\t' | b'\r' | b'\n') {
                            let rest = src[j..].trim_start();
                            rest.starts_with("extends ")
                                || rest.starts_with("extends\n")
                                || rest.starts_with(',')
                                || rest.starts_with('=')
                        } else {
                            !src[j + 1..].contains(&format!("</{tag}"))
                        };
                        if !is_ts_generic {
                            jsx_brace_stack.push((false, 0, tag.to_string()));
                            masked.push('<');
                            masked.push_str(tag);
                            i = j;
                            prev_prev_is_dot = false;
                            prev_tok = Some((format!("<{tag}"), true));
                            continue;
                        }
                    }
                }
            }
        }
        // Identifiers
        if is_ident_start(b) || b == b'$' {
            let start = i;
            i += 1;
            while i < n && (is_ident_char(bytes[i]) || bytes[i] == b'$') {
                i += 1;
            }
            let ident = &src[start..i];
            masked.push_str(ident);
            prev_prev_is_dot =
                matches!(prev_tok.as_ref(), Some((v, true)) if v == "." || v == "?.");
            prev_tok = Some((ident.to_string(), false));
            continue;
        }
        // Braces for template/JSX expressions
        if b == b'{' {
            if let Some(top) = template_brace_stack.last_mut() {
                *top += 1;
            }
            if let Some(top) = jsx_brace_stack.last_mut() {
                top.1 += 1;
            }
            masked.push('{');
            i += 1;
            prev_prev_is_dot = false;
            prev_tok = Some(("{".to_string(), true));
            continue;
        }
        if b == b'}' {
            if let Some(top) = template_brace_stack.last_mut() {
                *top = top.saturating_sub(1);
            }
            if let Some(top) = jsx_brace_stack.last_mut() {
                top.1 = top.1.saturating_sub(1);
                if top.1 == 0 && !top.0 {
                    top.0 = true;
                }
            }
            masked.push('}');
            i += 1;
            prev_prev_is_dot = false;
            prev_tok = Some(("}".to_string(), true));
            continue;
        }
        let ch = src[i..].chars().next().unwrap();
        masked.push(ch);
        i += ch.len_utf8();
        let tok_s = ch.to_string();
        prev_prev_is_dot = false;
        prev_tok = Some((tok_s, true));
    }

    let masked_lines: Vec<&str> = masked.split('\n').collect();
    masked_lines
        .into_iter()
        .enumerate()
        .map(|(idx, l)| {
            let in_code = line_starts_in_code.get(idx).copied().unwrap_or(true);
            (l.strip_suffix('\r').unwrap_or(l).to_string(), in_code)
        })
        .collect()
}

fn extract_js_ts(file_name: &str, ext_lower: &str, source_text: &str) -> ExtractedRaw {
    let source_text = source_text.strip_prefix('\u{FEFF}').unwrap_or(source_text);
    let language = match ext_lower {
        "ts" | "tsx" | "mts" | "cts" => "typescript",
        _ => "javascript",
    }
    .to_string();

    let synthetic_name = if file_name.ends_with(".d.ts") {
        "file.d.ts".to_string()
    } else if file_name.ends_with(".d.mts") {
        "file.d.mts".to_string()
    } else if file_name.ends_with(".d.cts") {
        "file.d.cts".to_string()
    } else {
        format!("file.{ext_lower}")
    };

    let allocator = Allocator::default();
    let source_type = SourceType::from_path(Path::new(&synthetic_name)).unwrap_or_default();
    let ret = Parser::new(&allocator, source_text, source_type).parse();

    let mut collector = JsAstCollector::new();
    collector.walk_program(&ret.program);

    if ret.panicked || !ret.errors.is_empty() {
        let allow_jsx = matches!(ext_lower, "jsx" | "tsx" | "js");
        let sanitized_lines = sanitize_js_ts_for_recovery(source_text, allow_jsx);
        let mut chunk = String::new();
        let mut chunk_line_count = 0usize;
        for (line, starts_in_code) in &sanitized_lines {
            if !*starts_in_code && chunk.is_empty() {
                continue;
            }
            chunk.push_str(line);
            chunk.push('\n');
            chunk_line_count += 1;
            let chunk_ok = {
                let chunk_alloc = Allocator::default();
                let chunk_ret = Parser::new(&chunk_alloc, &chunk, source_type).parse();
                if chunk_ret.errors.is_empty() && !chunk_ret.panicked {
                    collector.walk_program(&chunk_ret.program);
                    true
                } else {
                    false
                }
            };
            if chunk_ok {
                chunk.clear();
                chunk_line_count = 0;
                continue;
            }
            if chunk_line_count > 1 && *starts_in_code {
                let trimmed = line.trim_start();
                if trimmed.starts_with("import")
                    || trimmed.starts_with("export")
                    || trimmed.starts_with("require(")
                    || trimmed.starts_with("const ")
                    || trimmed.starts_with("let ")
                    || trimmed.starts_with("var ")
                    || trimmed.starts_with("function ")
                    || trimmed.starts_with("async function ")
                {
                    let line_ok = {
                        let line_alloc = Allocator::default();
                        let line_ret = Parser::new(&line_alloc, line, source_type).parse();
                        if line_ret.errors.is_empty() && !line_ret.panicked {
                            collector.walk_program(&line_ret.program);
                            true
                        } else {
                            false
                        }
                    };
                    if line_ok {
                        chunk.clear();
                        chunk_line_count = 0;
                        continue;
                    }
                }
            }
            if chunk_line_count > 16 {
                chunk.clear();
                chunk_line_count = 0;
            }
        }
        // Recover top-level malformed export declarations (e.g. `export function broken( { {`)
        // strictly on lines starting in executable code (`starts_in_code == true`).
        for (line, starts_in_code) in &sanitized_lines {
            if !*starts_in_code {
                continue;
            }
            let trimmed = line.trim_start();
            if let Some(rest) = trimmed.strip_prefix("export ") {
                let mut rest = rest.trim_start();
                for prefix in ["default ", "async ", "declare "] {
                    if let Some(next) = rest.strip_prefix(prefix) {
                        rest = next.trim_start();
                    }
                }
                for kw in [
                    "function ",
                    "class ",
                    "const ",
                    "let ",
                    "var ",
                    "type ",
                    "interface ",
                    "enum ",
                ] {
                    if let Some(after_kw) = rest.strip_prefix(kw) {
                        let ident: String = after_kw
                            .trim_start()
                            .trim_start_matches('*')
                            .trim_start()
                            .chars()
                            .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '$')
                            .collect();
                        if !ident.is_empty() && !ident.starts_with(|c: char| c.is_ascii_digit()) {
                            collector.exports.insert(ident);
                        }
                        break;
                    }
                }
            }
        }
    }

    let mut parse_errors = BTreeSet::new();
    if ret.panicked {
        parse_errors.insert("Parser panicked while parsing file".to_string());
    }
    for err in &ret.errors {
        parse_errors.insert(err.to_string());
    }

    ExtractedRaw {
        language,
        imports: collector.imports.into_iter().collect(),
        exports: collector.exports.into_iter().collect(),
        functions: collector.functions.into_iter().collect(),
        parse_errors: parse_errors.into_iter().collect(),
    }
}

// ── Python / Rust / Go Comment & String-Safe Scanners ────────────────────────

fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_'
}

fn is_ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Replace string literal contents with empty/placeholders or strip comments/strings cleanly.
/// For Python, strips `#` comments and replaces string contents with spaces while keeping quotes
/// (except capturing string literal tokens if needed).
fn strip_python_comments_and_strings(src: &str) -> (String, Vec<String>) {
    let bytes = src.as_bytes();
    let n = bytes.len();
    let mut out = String::with_capacity(n);
    let mut errors = Vec::new();
    let mut i = 0;

    while i < n {
        let b = bytes[i];
        if b == b'#' {
            while i < n && bytes[i] != b'\n' {
                i += 1;
            }
            if i < n {
                out.push('\n');
                i += 1;
            }
            continue;
        }
        if b == b'\'' || b == b'"' {
            let quote = b;
            let is_triple = i + 2 < n && bytes[i + 1] == quote && bytes[i + 2] == quote;
            if is_triple {
                i += 3;
                out.push_str("\"\"");
                let mut closed = false;
                while i < n {
                    if bytes[i] == b'\\' && i + 1 < n {
                        if bytes[i + 1] == b'\n' {
                            out.push('\n');
                        }
                        i += 2;
                        continue;
                    }
                    if i + 2 < n
                        && bytes[i] == quote
                        && bytes[i + 1] == quote
                        && bytes[i + 2] == quote
                    {
                        i += 3;
                        closed = true;
                        break;
                    }
                    if bytes[i] == b'\n' {
                        out.push('\n');
                    }
                    i += 1;
                }
                if !closed {
                    errors.push("Unterminated triple-quoted string".to_string());
                }
            } else {
                i += 1;
                out.push('"');
                let mut closed = false;
                while i < n {
                    if bytes[i] == b'\\' && i + 1 < n {
                        i += 2;
                        continue;
                    }
                    if bytes[i] == quote {
                        i += 1;
                        closed = true;
                        break;
                    }
                    if bytes[i] == b'\n' {
                        out.push('\n');
                        break;
                    }
                    i += 1;
                }
                out.push('"');
                if !closed {
                    errors.push("Unterminated string literal".to_string());
                }
            }
            continue;
        }
        let ch = src[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    (out, errors)
}

fn extract_python_all(src: &str) -> Option<BTreeSet<String>> {
    let bytes = src.as_bytes();
    let n = bytes.len();
    let mut i = 0;

    while i < n {
        let b = bytes[i];
        if b == b'#' {
            while i < n && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if b == b'\'' || b == b'"' {
            let quote = b;
            if i + 2 < n && bytes[i + 1] == quote && bytes[i + 2] == quote {
                i += 3;
                while i < n {
                    if bytes[i] == b'\\' && i + 1 < n {
                        i += 2;
                        continue;
                    }
                    if i + 2 < n
                        && bytes[i] == quote
                        && bytes[i + 1] == quote
                        && bytes[i + 2] == quote
                    {
                        i += 3;
                        break;
                    }
                    i += 1;
                }
            } else {
                i += 1;
                while i < n {
                    if bytes[i] == b'\\' && i + 1 < n {
                        i += 2;
                        continue;
                    }
                    if bytes[i] == quote || bytes[i] == b'\n' {
                        if bytes[i] == quote {
                            i += 1;
                        }
                        break;
                    }
                    i += 1;
                }
            }
            continue;
        }
        if is_ident_start(b) {
            let start = i;
            i += 1;
            while i < n && is_ident_char(bytes[i]) {
                i += 1;
            }
            if &src[start..i] == "__all__" {
                let mut p = i;
                while p < n && bytes[p].is_ascii_whitespace() {
                    p += 1;
                }
                if p < n && bytes[p] == b'=' {
                    p += 1;
                    while p < n && bytes[p].is_ascii_whitespace() {
                        p += 1;
                    }
                    if p < n && (bytes[p] == b'[' || bytes[p] == b'(') {
                        let close = if bytes[p] == b'[' { b']' } else { b')' };
                        p += 1;
                        let mut set = BTreeSet::new();
                        while p < n && bytes[p] != close {
                            if bytes[p] == b'#' {
                                while p < n && bytes[p] != b'\n' {
                                    p += 1;
                                }
                                continue;
                            }
                            if bytes[p] == b'\'' || bytes[p] == b'"' {
                                let q = bytes[p];
                                p += 1;
                                let mut val = String::new();
                                while p < n && bytes[p] != q && bytes[p] != b'\n' {
                                    if bytes[p] == b'\\' && p + 1 < n {
                                        val.push(bytes[p + 1] as char);
                                        p += 2;
                                    } else {
                                        let ch = src[p..].chars().next().unwrap();
                                        val.push(ch);
                                        p += ch.len_utf8();
                                    }
                                }
                                if p < n && bytes[p] == q {
                                    p += 1;
                                }
                                if !val.is_empty() {
                                    set.insert(val);
                                }
                                continue;
                            }
                            p += 1;
                        }
                        return Some(set);
                    }
                }
            }
            continue;
        }
        i += src[i..].chars().next().unwrap().len_utf8();
    }
    None
}

fn extract_python(source_text: &str) -> ExtractedRaw {
    let source_text = strip_utf8_bom(source_text);
    let (cleaned, lex_errors) = strip_python_comments_and_strings(source_text);
    let mut imports = BTreeSet::new();
    let exports: BTreeSet<String>;
    let mut functions = BTreeSet::new();
    let mut top_level_public = BTreeSet::new();
    let explicit_all = extract_python_all(source_text);

    // Track indentation and parenthesis depth across logical lines
    let mut paren_depth: i32 = 0;
    let mut pending_from_dots: Option<String> = None;
    for raw_line in cleaned.lines() {
        let indent = raw_line.len() - raw_line.trim_start_matches([' ', '\t']).len();
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }

        if paren_depth > 0 {
            if let Some(ref dots) = pending_from_dots {
                record_python_from_items(dots, line, &mut imports);
            }
        } else {
            // from X import ...
            if let Some(after_from) = line.strip_prefix("from") {
                if after_from
                    .chars()
                    .next()
                    .is_some_and(|c| c.is_whitespace() || c == '.')
                {
                    if let Some((import_kw, kw_len)) = find_py_import_kw(after_from) {
                        let module_part = after_from[..import_kw].trim();
                        if !module_part.is_empty() {
                            if module_part.bytes().all(|b| b == b'.') {
                                let after_import = &after_from[import_kw + kw_len..];
                                record_python_from_items(module_part, after_import, &mut imports);
                                pending_from_dots = Some(module_part.to_string());
                            } else {
                                imports.insert(module_part.to_string());
                            }
                        }
                    } else if let Some(stripped) = after_from.trim().strip_suffix("import") {
                        let module_part = stripped.trim();
                        if !module_part.is_empty() {
                            if module_part.bytes().all(|b| b == b'.') {
                                pending_from_dots = Some(module_part.to_string());
                            } else {
                                imports.insert(module_part.to_string());
                            }
                        }
                    }
                }
            } else if let Some(after_imp) = line.strip_prefix("import") {
                if after_imp.chars().next().is_some_and(|c| c.is_whitespace()) {
                    let rest = after_imp.trim().trim_end_matches('\\');
                    for item in rest.split(',') {
                        let mod_name = item.split_whitespace().next().unwrap_or("").trim();
                        if !mod_name.is_empty()
                            && mod_name.bytes().all(|b| is_ident_char(b) || b == b'.')
                        {
                            imports.insert(mod_name.to_string());
                        }
                    }
                }
            }

            // def / async def
            let def_rest = line
                .strip_prefix("async ")
                .map(|s| s.trim_start())
                .unwrap_or(line);
            if let Some(after_def) = def_rest.strip_prefix("def") {
                if after_def.chars().next().is_some_and(|c| c.is_whitespace()) {
                    let name_part = after_def.trim_start();
                    let name: String = name_part
                        .bytes()
                        .take_while(|&b| is_ident_char(b))
                        .map(|b| b as char)
                        .collect();
                    if !name.is_empty() {
                        functions.insert(name.clone());
                        if indent == 0 && !name.starts_with('_') {
                            top_level_public.insert(name);
                        }
                    }
                }
            } else if let Some(after_cls) = line.strip_prefix("class") {
                if after_cls.chars().next().is_some_and(|c| c.is_whitespace()) {
                    let name_part = after_cls.trim_start();
                    let name: String = name_part
                        .bytes()
                        .take_while(|&b| is_ident_char(b))
                        .map(|b| b as char)
                        .collect();
                    if indent == 0 && !name.is_empty() && !name.starts_with('_') {
                        top_level_public.insert(name);
                    }
                }
            }
        }

        for b in line.bytes() {
            match b {
                b'(' | b'[' | b'{' => paren_depth += 1,
                b')' | b']' | b'}' => paren_depth = (paren_depth - 1).max(0),
                _ => {}
            }
        }
        if paren_depth == 0 {
            pending_from_dots = None;
        }
    }

    if let Some(all_set) = explicit_all {
        exports = all_set;
    } else {
        exports = top_level_public;
    }

    let parse_errors: BTreeSet<String> = lex_errors.into_iter().collect();

    ExtractedRaw {
        language: "python".to_string(),
        imports: imports.into_iter().collect(),
        exports: exports.into_iter().collect(),
        functions: functions.into_iter().collect(),
        parse_errors: parse_errors.into_iter().collect(),
    }
}

fn strip_c_style_comments_and_strings(src: &str, is_rust: bool) -> (String, Vec<String>) {
    let bytes = src.as_bytes();
    let n = bytes.len();
    let mut out = String::with_capacity(n);
    let mut errors = Vec::new();
    let mut i = 0;

    while i < n {
        let b = bytes[i];
        // Line comment
        if b == b'/' && i + 1 < n && bytes[i + 1] == b'/' {
            while i < n && bytes[i] != b'\n' {
                i += 1;
            }
            if i < n {
                out.push('\n');
                i += 1;
            }
            continue;
        }
        // Block comment (Rust supports nested /* /* */ */)
        if b == b'/' && i + 1 < n && bytes[i + 1] == b'*' {
            i += 2;
            let mut depth = 1usize;
            while i < n && depth > 0 {
                if is_rust && i + 1 < n && bytes[i] == b'/' && bytes[i + 1] == b'*' {
                    depth += 1;
                    i += 2;
                } else if i + 1 < n && bytes[i] == b'*' && bytes[i + 1] == b'/' {
                    depth -= 1;
                    i += 2;
                } else {
                    if bytes[i] == b'\n' {
                        out.push('\n');
                    }
                    i += 1;
                }
            }
            if depth > 0 {
                errors.push("Unterminated block comment".to_string());
            } else {
                out.push(' ');
            }
            continue;
        }
        // Rust raw strings r#"..."# / r"..."
        if is_rust
            && (b == b'r' || b == b'b')
            && i + 1 < n
            && (bytes[i + 1] == b'"' || bytes[i + 1] == b'#')
        {
            let start_pos = if b == b'b' && i + 1 < n && bytes[i + 1] == b'r' {
                i + 2
            } else if b == b'r' {
                i + 1
            } else {
                0
            };
            if start_pos > 0 && start_pos < n {
                let mut hashes = 0usize;
                let mut p = start_pos;
                while p < n && bytes[p] == b'#' {
                    hashes += 1;
                    p += 1;
                }
                if p < n && bytes[p] == b'"' {
                    i = p + 1;
                    out.push_str("\"\"");
                    let mut closed = false;
                    while i < n {
                        if bytes[i] == b'"' {
                            let mut matched = 0usize;
                            while matched < hashes
                                && i + 1 + matched < n
                                && bytes[i + 1 + matched] == b'#'
                            {
                                matched += 1;
                            }
                            if matched == hashes {
                                i += 1 + hashes;
                                closed = true;
                                break;
                            }
                        }
                        if bytes[i] == b'\n' {
                            out.push('\n');
                        }
                        i += 1;
                    }
                    if !closed {
                        errors.push("Unterminated raw string literal".to_string());
                    }
                    continue;
                }
            }
        }
        // Double-quoted string
        if b == b'"' {
            i += 1;
            out.push('"');
            let mut closed = false;
            while i < n {
                if bytes[i] == b'\\' && i + 1 < n {
                    i += 2;
                    continue;
                }
                if bytes[i] == b'"' {
                    i += 1;
                    closed = true;
                    break;
                }
                if bytes[i] == b'\n' {
                    out.push('\n');
                }
                i += 1;
            }
            out.push('"');
            if !closed {
                errors.push("Unterminated string literal".to_string());
            }
            continue;
        }
        // Go raw backtick string
        if !is_rust && b == b'`' {
            i += 1;
            out.push_str("\"\"");
            let mut closed = false;
            while i < n {
                if bytes[i] == b'`' {
                    i += 1;
                    closed = true;
                    break;
                }
                if bytes[i] == b'\n' {
                    out.push('\n');
                }
                i += 1;
            }
            if !closed {
                errors.push("Unterminated raw string literal".to_string());
            }
            continue;
        }
        // Char / rune literal (careful with Rust lifetimes `'a`!)
        if b == b'\'' {
            if is_rust {
                // Only treat as char literal if closing `'` appears within short escape/char window
                let mut look = i + 1;
                if look < n && bytes[look] == b'\\' {
                    look += 2;
                    while look < n && look < i + 12 && bytes[look] != b'\'' && bytes[look] != b'\n'
                    {
                        look += 1;
                    }
                    if look < n && bytes[look] == b'\'' {
                        i = look + 1;
                        out.push_str("''");
                        continue;
                    }
                } else if look < n {
                    let ch = src[look..].chars().next().unwrap();
                    let after_ch = look + ch.len_utf8();
                    if after_ch < n && bytes[after_ch] == b'\'' {
                        i = after_ch + 1;
                        out.push_str("''");
                        continue;
                    }
                }
                // Otherwise it's a lifetime `'a` — keep `'`
                out.push('\'');
                i += 1;
                continue;
            } else {
                // Go rune literal
                i += 1;
                out.push_str("''");
                while i < n {
                    if bytes[i] == b'\\' && i + 1 < n {
                        i += 2;
                        continue;
                    }
                    if bytes[i] == b'\'' || bytes[i] == b'\n' {
                        if bytes[i] == b'\'' {
                            i += 1;
                        }
                        break;
                    }
                    i += 1;
                }
                continue;
            }
        }
        let ch = src[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    (out, errors)
}

fn tokenize_ident_and_punct(src: &str) -> Vec<String> {
    let bytes = src.as_bytes();
    let n = bytes.len();
    let mut tokens = Vec::new();
    let mut i = 0;

    while i < n {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if is_ident_start(b) {
            let start = i;
            i += 1;
            while i < n && is_ident_char(bytes[i]) {
                i += 1;
            }
            tokens.push(src[start..i].to_string());
            continue;
        }
        if b == b':' && i + 1 < n && bytes[i + 1] == b':' {
            tokens.push("::".to_string());
            i += 2;
            continue;
        }
        if b == b'"' {
            let start = i;
            i += 1;
            while i < n && bytes[i] != b'"' {
                i += 1;
            }
            if i < n {
                i += 1;
            }
            tokens.push(src[start..i].to_string());
            continue;
        }
        let ch = src[i..].chars().next().unwrap();
        tokens.push(ch.to_string());
        i += ch.len_utf8();
    }
    tokens
}

fn expand_rust_use_tree(
    tokens: &[String],
    mut idx: usize,
    prefix: &str,
    out: &mut BTreeSet<String>,
) -> usize {
    let mut cur_prefix = prefix.to_string();
    while idx < tokens.len() {
        let tok = &tokens[idx];
        if tok == ";" || tok == "}" || tok == "," {
            if !cur_prefix.is_empty() && cur_prefix != prefix {
                out.insert(cur_prefix);
            }
            return idx;
        }
        if tok == "{" {
            idx += 1;
            while idx < tokens.len() && tokens[idx] != "}" {
                idx = expand_rust_use_tree(tokens, idx, &cur_prefix, out);
                if idx < tokens.len() && tokens[idx] == "," {
                    idx += 1;
                } else {
                    break;
                }
            }
            if idx < tokens.len() && tokens[idx] == "}" {
                idx += 1;
            }
            return idx;
        }
        if tok == "as" {
            // Skip alias identifier
            if !cur_prefix.is_empty() {
                out.insert(cur_prefix);
            }
            idx += 2;
            while idx < tokens.len()
                && tokens[idx] != ";"
                && tokens[idx] != ","
                && tokens[idx] != "}"
            {
                idx += 1;
            }
            return idx;
        }
        if tok == "::" {
            idx += 1;
            continue;
        }
        if tok == "*" {
            if !cur_prefix.is_empty() {
                out.insert(cur_prefix);
                cur_prefix = String::new();
            }
            idx += 1;
            continue;
        }
        if tok == "self" {
            if cur_prefix.is_empty() {
                cur_prefix = "self".to_string();
            } else {
                out.insert(cur_prefix.clone());
                cur_prefix = String::new();
            }
            idx += 1;
            continue;
        }
        if is_ident_start(tok.as_bytes()[0]) {
            if cur_prefix.is_empty() {
                cur_prefix = tok.clone();
            } else {
                cur_prefix = format!("{cur_prefix}::{tok}");
            }
        }
        idx += 1;
    }
    if !cur_prefix.is_empty() && cur_prefix != prefix {
        out.insert(cur_prefix);
    }
    idx
}

fn extract_rust(source_text: &str) -> ExtractedRaw {
    let source_text = strip_utf8_bom(source_text);
    let (cleaned, lex_errors) = strip_c_style_comments_and_strings(source_text, true);
    let tokens = tokenize_ident_and_punct(&cleaned);
    let mut imports = BTreeSet::new();
    let mut exports = BTreeSet::new();
    let mut functions = BTreeSet::new();

    let n = tokens.len();
    let mut i = 0;
    let mut brace_depth: i32 = 0;
    let mut is_pub = false;
    let mut pub_depth: i32 = -1;

    while i < n {
        let tok = &tokens[i];
        if tok == "{" {
            brace_depth += 1;
            is_pub = false;
            i += 1;
            continue;
        }
        if tok == "}" {
            brace_depth = (brace_depth - 1).max(0);
            is_pub = false;
            i += 1;
            continue;
        }
        if tok == ";" {
            is_pub = false;
            i += 1;
            continue;
        }

        if tok == "pub" {
            is_pub = true;
            pub_depth = brace_depth;
            i += 1;
            // Skip optional pub(crate) / pub(super) / pub(in ...)
            if i < n && tokens[i] == "(" {
                let mut pd = 1;
                i += 1;
                while i < n && pd > 0 {
                    if tokens[i] == "(" {
                        pd += 1;
                    } else if tokens[i] == ")" {
                        pd -= 1;
                    }
                    i += 1;
                }
            }
            continue;
        }

        if tok == "use" {
            let mut end = i + 1;
            let mut tree_out = BTreeSet::new();
            end = expand_rust_use_tree(&tokens, end, "", &mut tree_out);
            for path_str in &tree_out {
                imports.insert(path_str.clone());
                if is_pub && pub_depth == brace_depth {
                    if let Some(last) = path_str.rsplit("::").next() {
                        exports.insert(last.to_string());
                    }
                }
            }
            is_pub = false;
            i = end + 1;
            continue;
        }

        if tok == "mod" && i + 2 < n && is_ident_start(tokens[i + 1].as_bytes()[0]) {
            let mod_name = &tokens[i + 1];
            if tokens[i + 2] == ";" {
                imports.insert(format!("mod::{mod_name}"));
                if is_pub && pub_depth == brace_depth {
                    exports.insert(mod_name.clone());
                }
                is_pub = false;
                i += 3;
                continue;
            } else if tokens[i + 2] == "{" {
                if is_pub && pub_depth == brace_depth {
                    exports.insert(mod_name.clone());
                }
                is_pub = false;
                i += 2;
                continue;
            }
        }

        if tok == "fn" && i + 1 < n && is_ident_start(tokens[i + 1].as_bytes()[0]) {
            let fn_name = &tokens[i + 1];
            functions.insert(fn_name.clone());
            if is_pub && pub_depth == brace_depth && brace_depth == 0 {
                exports.insert(fn_name.clone());
            }
            is_pub = false;
            i += 2;
            continue;
        }

        if tok == "const" && i + 1 < n {
            if matches!(tokens[i + 1].as_str(), "fn" | "unsafe" | "extern") {
                i += 1;
                continue;
            }
            if is_ident_start(tokens[i + 1].as_bytes()[0]) {
                if is_pub && pub_depth == brace_depth && brace_depth == 0 {
                    exports.insert(tokens[i + 1].clone());
                }
                is_pub = false;
                i += 2;
                continue;
            }
        }

        if tok == "static" && i + 1 < n {
            if tokens[i + 1] == "mut" && i + 2 < n && is_ident_start(tokens[i + 2].as_bytes()[0]) {
                if is_pub && pub_depth == brace_depth && brace_depth == 0 {
                    exports.insert(tokens[i + 2].clone());
                }
                is_pub = false;
                i += 3;
                continue;
            }
            if is_ident_start(tokens[i + 1].as_bytes()[0]) {
                if is_pub && pub_depth == brace_depth && brace_depth == 0 {
                    exports.insert(tokens[i + 1].clone());
                }
                is_pub = false;
                i += 2;
                continue;
            }
        }

        if matches!(tok.as_str(), "struct" | "enum" | "trait" | "type")
            && i + 1 < n
            && is_ident_start(tokens[i + 1].as_bytes()[0])
        {
            if is_pub && pub_depth == brace_depth && brace_depth == 0 {
                exports.insert(tokens[i + 1].clone());
            }
            is_pub = false;
            i += 2;
            continue;
        }

        if !matches!(
            tok.as_str(),
            "async" | "unsafe" | "const" | "extern" | "default"
        ) && !tok.starts_with('"')
        {
            is_pub = false;
        }
        i += 1;
    }

    let parse_errors: BTreeSet<String> = lex_errors.into_iter().collect();

    ExtractedRaw {
        language: "rust".to_string(),
        imports: imports.into_iter().collect(),
        exports: exports.into_iter().collect(),
        functions: functions.into_iter().collect(),
        parse_errors: parse_errors.into_iter().collect(),
    }
}

struct GoToken {
    is_str: bool,
    text: String,
    line: usize,
}

fn is_go_asi_end(tok: &GoToken) -> bool {
    if tok.is_str || tok.text == "'" {
        return true;
    }
    if matches!(tok.text.as_str(), ")" | "]" | "}" | "++" | "--") {
        return true;
    }
    tok.text
        .bytes()
        .last()
        .is_some_and(|b| b.is_ascii_alphanumeric() || b == b'_')
}

fn extract_go(source_text: &str) -> ExtractedRaw {
    let source_text = strip_utf8_bom(source_text);
    let mut imports = BTreeSet::new();
    let mut exports = BTreeSet::new();
    let mut functions = BTreeSet::new();
    let mut lex_errors = Vec::new();

    // Scan source_text skipping comments to extract Go import paths and top-level decls accurately
    let bytes = source_text.as_bytes();
    let n = bytes.len();
    let mut i = 0;
    let mut line: usize = 1;
    let mut go_tokens: Vec<GoToken> = Vec::new();

    while i < n {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            if b == b'\n' {
                line += 1;
            }
            i += 1;
            continue;
        }
        if b == b'/' && i + 1 < n && bytes[i + 1] == b'/' {
            while i < n && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if b == b'/' && i + 1 < n && bytes[i + 1] == b'*' {
            i += 2;
            let mut closed = false;
            while i + 1 < n {
                if bytes[i] == b'*' && bytes[i + 1] == b'/' {
                    i += 2;
                    closed = true;
                    break;
                }
                if bytes[i] == b'\n' {
                    line += 1;
                }
                i += 1;
            }
            if !closed {
                while i < n {
                    if bytes[i] == b'\n' {
                        line += 1;
                    }
                    i += 1;
                }
                lex_errors.push("Unterminated block comment".to_string());
            }
            continue;
        }
        if b == b'"' {
            let tok_line = line;
            i += 1;
            let mut val = String::new();
            let mut closed = false;
            while i < n && bytes[i] != b'\n' {
                if bytes[i] == b'\\' && i + 1 < n {
                    val.push(bytes[i + 1] as char);
                    i += 2;
                } else if bytes[i] == b'"' {
                    i += 1;
                    closed = true;
                    break;
                } else {
                    let ch = source_text[i..].chars().next().unwrap();
                    val.push(ch);
                    i += ch.len_utf8();
                }
            }
            if !closed {
                lex_errors.push("Unterminated string literal".to_string());
            }
            go_tokens.push(GoToken {
                is_str: true,
                text: val,
                line: tok_line,
            });
            continue;
        }
        if b == b'`' {
            let tok_line = line;
            i += 1;
            let start = i;
            let mut closed = false;
            while i < n {
                if bytes[i] == b'`' {
                    closed = true;
                    break;
                }
                if bytes[i] == b'\n' {
                    line += 1;
                }
                i += 1;
            }
            let val = source_text[start..i].to_string();
            if closed {
                i += 1;
            } else {
                lex_errors.push("Unterminated raw string literal".to_string());
            }
            go_tokens.push(GoToken {
                is_str: true,
                text: val,
                line: tok_line,
            });
            continue;
        }
        if b == b'\'' {
            let tok_line = line;
            i += 1;
            while i < n && bytes[i] != b'\'' && bytes[i] != b'\n' {
                if bytes[i] == b'\\' && i + 1 < n {
                    i += 2;
                } else {
                    i += 1;
                }
            }
            if i < n && bytes[i] == b'\'' {
                i += 1;
            }
            go_tokens.push(GoToken {
                is_str: false,
                text: "'".to_string(),
                line: tok_line,
            });
            continue;
        }
        if is_ident_start(b) {
            let tok_line = line;
            let start = i;
            i += 1;
            while i < n && is_ident_char(bytes[i]) {
                i += 1;
            }
            go_tokens.push(GoToken {
                is_str: false,
                text: source_text[start..i].to_string(),
                line: tok_line,
            });
            continue;
        }
        if b.is_ascii_digit() {
            let tok_line = line;
            let start = i;
            i += 1;
            while i < n && (bytes[i].is_ascii_alphanumeric() || matches!(bytes[i], b'_' | b'.')) {
                i += 1;
            }
            go_tokens.push(GoToken {
                is_str: false,
                text: source_text[start..i].to_string(),
                line: tok_line,
            });
            continue;
        }
        if (b == b'+' || b == b'-') && i + 1 < n && bytes[i + 1] == b {
            go_tokens.push(GoToken {
                is_str: false,
                text: source_text[i..i + 2].to_string(),
                line,
            });
            i += 2;
            continue;
        }
        let ch = source_text[i..].chars().next().unwrap();
        go_tokens.push(GoToken {
            is_str: false,
            text: ch.to_string(),
            line,
        });
        i += ch.len_utf8();
    }

    let tn = go_tokens.len();
    let mut ti = 0;
    let mut brace_depth: i32 = 0;
    while ti < tn {
        let is_str = go_tokens[ti].is_str;
        let tok_line = go_tokens[ti].line;
        if !is_str && go_tokens[ti].text == "{" {
            brace_depth += 1;
            ti += 1;
            continue;
        }
        if !is_str && go_tokens[ti].text == "}" {
            brace_depth = (brace_depth - 1).max(0);
            ti += 1;
            continue;
        }
        if !is_str && go_tokens[ti].text == "import" && brace_depth == 0 {
            ti += 1;
            if ti < tn && !go_tokens[ti].is_str && go_tokens[ti].text == "(" {
                ti += 1;
                while ti < tn && (go_tokens[ti].is_str || go_tokens[ti].text != ")") {
                    if go_tokens[ti].is_str && !go_tokens[ti].text.is_empty() {
                        imports.insert(go_tokens[ti].text.clone());
                    }
                    ti += 1;
                }
            } else {
                while ti < tn && go_tokens[ti].line == tok_line {
                    if go_tokens[ti].is_str {
                        if !go_tokens[ti].text.is_empty() {
                            imports.insert(go_tokens[ti].text.clone());
                        }
                        break;
                    }
                    if matches!(go_tokens[ti].text.as_str(), ";" | "func" | "package") {
                        break;
                    }
                    ti += 1;
                }
            }
            ti += 1;
            continue;
        }
        if !is_str && go_tokens[ti].text == "func" && brace_depth == 0 {
            ti += 1;
            if ti < tn && !go_tokens[ti].is_str && go_tokens[ti].text == "(" {
                // Method receiver: func (r *Receiver) Name(...)
                let mut pd = 1;
                ti += 1;
                while ti < tn && pd > 0 {
                    if !go_tokens[ti].is_str && go_tokens[ti].text == "(" {
                        pd += 1;
                    } else if !go_tokens[ti].is_str && go_tokens[ti].text == ")" {
                        pd -= 1;
                    }
                    ti += 1;
                }
            }
            if ti < tn && !go_tokens[ti].is_str && is_ident_start(go_tokens[ti].text.as_bytes()[0])
            {
                let name = &go_tokens[ti].text;
                functions.insert(name.clone());
                if name.as_bytes()[0].is_ascii_uppercase() {
                    exports.insert(name.clone());
                }
            }
            ti += 1;
            continue;
        }
        if !is_str
            && brace_depth == 0
            && matches!(go_tokens[ti].text.as_str(), "type" | "var" | "const")
            && ti + 1 < tn
        {
            if !go_tokens[ti + 1].is_str && go_tokens[ti + 1].text == "(" {
                // Grouped var/const/type block — track Go ASI newlines and nested delimiters
                ti += 2;
                let group_start = ti;
                let mut expect_ident = true;
                let mut in_lhs_list = false;
                let mut pd: i32 = 0;
                let mut bd: i32 = 0;
                let mut cd: i32 = 0;
                while ti < tn {
                    if ti > group_start
                        && pd == 0
                        && bd == 0
                        && cd == 0
                        && go_tokens[ti].line > go_tokens[ti - 1].line
                        && is_go_asi_end(&go_tokens[ti - 1])
                    {
                        expect_ident = true;
                        in_lhs_list = false;
                    }
                    let g_str = go_tokens[ti].is_str;
                    let g_txt = go_tokens[ti].text.as_str();
                    if !g_str && g_txt == ")" && pd == 0 && bd == 0 && cd == 0 {
                        break;
                    }
                    if !g_str {
                        match g_txt {
                            "(" => {
                                pd += 1;
                                expect_ident = false;
                                in_lhs_list = false;
                                ti += 1;
                                continue;
                            }
                            ")" => {
                                pd = (pd - 1).max(0);
                                ti += 1;
                                continue;
                            }
                            "[" => {
                                bd += 1;
                                expect_ident = false;
                                in_lhs_list = false;
                                ti += 1;
                                continue;
                            }
                            "]" => {
                                bd = (bd - 1).max(0);
                                ti += 1;
                                continue;
                            }
                            "{" => {
                                cd += 1;
                                expect_ident = false;
                                in_lhs_list = false;
                                ti += 1;
                                continue;
                            }
                            "}" => {
                                cd = (cd - 1).max(0);
                                ti += 1;
                                continue;
                            }
                            _ => {}
                        }
                    }
                    if pd == 0 && bd == 0 && cd == 0 {
                        if !g_str && g_txt == ";" {
                            expect_ident = true;
                            in_lhs_list = false;
                        } else if expect_ident && !g_str && is_ident_start(g_txt.as_bytes()[0]) {
                            if g_txt.as_bytes()[0].is_ascii_uppercase() {
                                exports.insert(g_txt.to_string());
                            }
                            expect_ident = false;
                            in_lhs_list = true;
                        } else if in_lhs_list && !g_str && g_txt == "," {
                            expect_ident = true;
                        } else {
                            in_lhs_list = false;
                        }
                    }
                    ti += 1;
                }
            } else if !go_tokens[ti + 1].is_str
                && is_ident_start(go_tokens[ti + 1].text.as_bytes()[0])
            {
                let name = &go_tokens[ti + 1].text;
                if name.as_bytes()[0].is_ascii_uppercase() {
                    exports.insert(name.clone());
                }
            }
        }
        ti += 1;
    }

    let parse_errors: BTreeSet<String> = lex_errors.into_iter().collect();

    ExtractedRaw {
        language: "go".to_string(),
        imports: imports.into_iter().collect(),
        exports: exports.into_iter().collect(),
        functions: functions.into_iter().collect(),
        parse_errors: parse_errors.into_iter().collect(),
    }
}

// ── TSConfig / JSConfig & Canonical Import Resolution ────────────────────────

fn strip_jsonc_comments_and_trailing_commas(raw: &str) -> String {
    let raw = strip_utf8_bom(raw);
    let bytes = raw.as_bytes();
    let n = bytes.len();
    let mut no_comments = String::with_capacity(n);
    let mut i = 0;

    while i < n {
        let b = bytes[i];
        if b == b'"' {
            no_comments.push('"');
            i += 1;
            while i < n {
                if bytes[i] == b'\\' && i + 1 < n {
                    no_comments.push(bytes[i] as char);
                    no_comments.push(bytes[i + 1] as char);
                    i += 2;
                    continue;
                }
                if bytes[i] == b'"' {
                    no_comments.push('"');
                    i += 1;
                    break;
                }
                let ch = raw[i..].chars().next().unwrap();
                no_comments.push(ch);
                i += ch.len_utf8();
            }
            continue;
        }
        if b == b'/' && i + 1 < n && bytes[i + 1] == b'/' {
            while i < n && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if b == b'/' && i + 1 < n && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < n && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(n);
            continue;
        }
        let ch = raw[i..].chars().next().unwrap();
        no_comments.push(ch);
        i += ch.len_utf8();
    }

    // Remove trailing commas before `}` or `]` outside strings
    let nb = no_comments.as_bytes();
    let m = nb.len();
    let mut out = String::with_capacity(m);
    let mut j = 0;
    while j < m {
        let b = nb[j];
        if b == b'"' {
            out.push('"');
            j += 1;
            while j < m {
                if nb[j] == b'\\' && j + 1 < m {
                    out.push(nb[j] as char);
                    out.push(nb[j + 1] as char);
                    j += 2;
                    continue;
                }
                if nb[j] == b'"' {
                    out.push('"');
                    j += 1;
                    break;
                }
                let ch = no_comments[j..].chars().next().unwrap();
                out.push(ch);
                j += ch.len_utf8();
            }
            continue;
        }
        if b == b',' {
            let mut k = j + 1;
            while k < m && nb[k].is_ascii_whitespace() {
                k += 1;
            }
            if k < m && (nb[k] == b'}' || nb[k] == b']') {
                j += 1;
                continue;
            }
        }
        let ch = no_comments[j..].chars().next().unwrap();
        out.push(ch);
        j += ch.len_utf8();
    }
    out
}

fn is_safe_regular_file(canonical_root: &Path, path: &Path) -> bool {
    match fs::symlink_metadata(path) {
        Ok(m) => {
            !m.file_type().is_symlink()
                && m.file_type().is_file()
                && assert_within_root(canonical_root, path).is_ok()
        }
        Err(_) => false,
    }
}

fn resolve_ts_extends_path(
    canonical_root: &Path,
    cfg_dir: &Path,
    ext_str: &str,
) -> Option<PathBuf> {
    if !ext_str.starts_with('.') {
        return None;
    }
    let base = cfg_dir.join(ext_str);
    let candidates = [
        base.clone(),
        PathBuf::from(format!("{}.json", base.display())),
        base.join("tsconfig.json"),
    ];
    candidates
        .into_iter()
        .find(|cand| is_safe_regular_file(canonical_root, cand))
}

fn merge_ts_configs(mut base: TsConfig, ext: TsConfig) -> TsConfig {
    if ext.base_url_rel.is_some() {
        base.base_url_rel = ext.base_url_rel;
    }
    if !ext.paths.is_empty() {
        base.paths = ext.paths;
        base.paths_dir_rel = ext.paths_dir_rel;
    }
    base
}

fn load_ts_config_file(canonical_root: &Path, cfg_path: &Path, depth: usize) -> Option<TsConfig> {
    if depth > 5 || !is_safe_regular_file(canonical_root, cfg_path) {
        return None;
    }
    let raw = fs::read_to_string(cfg_path).ok()?;
    let cleaned = strip_jsonc_comments_and_trailing_commas(&raw);
    let val: serde_json::Value = serde_json::from_str(&cleaned).ok()?;

    let cfg_dir = cfg_path.parent()?;
    let cfg_dir_rel = rel_posix_from_root(canonical_root, cfg_dir).unwrap_or_default();

    let mut config = TsConfig {
        config_dir_rel: cfg_dir_rel.clone(),
        base_url_rel: None,
        paths_dir_rel: cfg_dir_rel.clone(),
        paths: Vec::new(),
    };

    if let Some(extends_val) = val.get("extends") {
        let mut ext_list: Vec<&str> = Vec::new();
        if let Some(s) = extends_val.as_str() {
            ext_list.push(s);
        } else if let Some(arr) = extends_val.as_array() {
            for item in arr {
                if let Some(s) = item.as_str() {
                    ext_list.push(s);
                }
            }
        }
        for ext_str in ext_list {
            if let Some(ext_path) = resolve_ts_extends_path(canonical_root, cfg_dir, ext_str) {
                if let Some(ext_cfg) = load_ts_config_file(canonical_root, &ext_path, depth + 1) {
                    config = merge_ts_configs(config, ext_cfg);
                }
            }
        }
    }
    config.config_dir_rel = cfg_dir_rel.clone();

    if let Some(opts) = val.get("compilerOptions").and_then(|v| v.as_object()) {
        if let Some(base_url) = opts.get("baseUrl").and_then(|v| v.as_str()) {
            let joined = posix_join(&cfg_dir_rel, base_url);
            if joined == "." || is_rel_contained(&joined) {
                config.base_url_rel = Some(if joined == "." {
                    "".to_string()
                } else {
                    joined
                });
            }
        }
        if let Some(paths_obj) = opts.get("paths").and_then(|v| v.as_object()) {
            let mut parsed_paths = Vec::new();
            for (pat, targets_val) in paths_obj {
                if let Some(arr) = targets_val.as_array() {
                    let targets: Vec<String> = arr
                        .iter()
                        .filter_map(|v| v.as_str().map(|s| s.to_string()))
                        .collect();
                    if !targets.is_empty() {
                        parsed_paths.push((pat.clone(), targets));
                    }
                }
            }
            if !parsed_paths.is_empty() {
                config.paths = parsed_paths;
                config.paths_dir_rel = cfg_dir_rel;
            }
        }
    }

    Some(config)
}

fn find_ts_config_for_file(
    canonical_root: &Path,
    rel_file: &str,
    cache: &mut HashMap<String, Option<TsConfig>>,
) -> Option<TsConfig> {
    let mut dir_rel = posix_dirname(rel_file);
    loop {
        if let Some(cached) = cache.get(&dir_rel) {
            if cached.is_some() {
                return cached.clone();
            }
        } else {
            let dir_path = if dir_rel.is_empty() {
                canonical_root.to_path_buf()
            } else {
                canonical_root.join(&dir_rel)
            };
            let ts_path = dir_path.join("tsconfig.json");
            let js_path = dir_path.join("jsconfig.json");
            let loaded = if ts_path.is_file() {
                load_ts_config_file(canonical_root, &ts_path, 0)
            } else if js_path.is_file() {
                load_ts_config_file(canonical_root, &js_path, 0)
            } else {
                None
            };
            cache.insert(dir_rel.clone(), loaded.clone());
            if loaded.is_some() {
                return loaded;
            }
        }

        if dir_rel.is_empty() {
            break;
        }
        dir_rel = posix_dirname(&dir_rel);
    }
    None
}

fn probe_js_ts_candidates(base_rel: &str, known_files: &HashSet<String>) -> Option<String> {
    let norm = posix_normalize(base_rel);
    if !is_rel_contained(&norm) {
        return None;
    }

    let stripped = norm.trim_end_matches('/');
    if stripped == "." || stripped.is_empty() {
        for ext in JS_TS_EXTS {
            let cand = format!("index.{ext}");
            if known_files.contains(&cand) {
                return Some(cand);
            }
        }
        return None;
    }

    if known_files.contains(stripped) {
        return Some(stripped.to_string());
    }

    for ext in JS_TS_EXTS {
        let cand = format!("{stripped}.{ext}");
        if known_files.contains(&cand) {
            return Some(cand);
        }
    }

    // TS ESM extension remapping: .js -> .ts / .tsx / .d.ts, .jsx -> .tsx / .ts, .mjs -> .mts, .cjs -> .cts
    let remap_pairs: &[(&str, &[&str])] = &[
        (".js", &[".ts", ".tsx", ".d.ts"]),
        (".jsx", &[".tsx", ".ts"]),
        (".mjs", &[".mts"]),
        (".cjs", &[".cts"]),
    ];
    for &(from_ext, to_exts) in remap_pairs {
        if let Some(stem) = stripped.strip_suffix(from_ext) {
            for to_ext in to_exts {
                let cand = format!("{stem}{to_ext}");
                if known_files.contains(&cand) {
                    return Some(cand);
                }
            }
        }
    }

    for ext in JS_TS_EXTS {
        let cand = format!("{stripped}/index.{ext}");
        if known_files.contains(&cand) {
            return Some(cand);
        }
    }

    None
}

fn resolve_js_ts_import(
    importer_rel: &str,
    specifier: &str,
    known_files: &HashSet<String>,
    ts_config: Option<&TsConfig>,
) -> ResolvedImport {
    if specifier.starts_with('/') {
        return ResolvedImport {
            specifier: specifier.to_string(),
            target: None,
            status: "unresolved".to_string(),
        };
    }

    if specifier.starts_with("./")
        || specifier.starts_with("../")
        || specifier == "."
        || specifier == ".."
    {
        let dir = posix_dirname(importer_rel);
        let joined = posix_join(&dir, specifier);
        if let Some(hit) = probe_js_ts_candidates(&joined, known_files) {
            return ResolvedImport {
                specifier: specifier.to_string(),
                target: Some(hit),
                status: "resolved".to_string(),
            };
        }
        return ResolvedImport {
            specifier: specifier.to_string(),
            target: None,
            status: "unresolved".to_string(),
        };
    }

    if let Some(cfg) = ts_config {
        let paths_anchor = cfg.base_url_rel.as_deref().unwrap_or(&cfg.paths_dir_rel);

        // Match tsconfig paths (longest prefix wins; exact match wins over wildcard)
        let mut best_match: Option<(bool, usize, String, &Vec<String>)> = None;
        for (pattern, targets) in &cfg.paths {
            if let Some(star_idx) = pattern.find('*') {
                let prefix = &pattern[..star_idx];
                let suffix = &pattern[star_idx + 1..];
                if specifier.starts_with(prefix)
                    && specifier.ends_with(suffix)
                    && specifier.len() >= prefix.len() + suffix.len()
                {
                    let captured =
                        specifier[prefix.len()..specifier.len() - suffix.len()].to_string();
                    let take = match &best_match {
                        None => true,
                        Some((true, _, _, _)) => false,
                        Some((false, best_len, _, _)) => prefix.len() > *best_len,
                    };
                    if take {
                        best_match = Some((false, prefix.len(), captured, targets));
                    }
                }
            } else if specifier == pattern {
                best_match = Some((true, pattern.len(), String::new(), targets));
                break;
            }
        }

        if let Some((_, _, captured, targets)) = best_match {
            for tmpl in targets {
                let sub = tmpl.replace('*', &captured);
                let joined = posix_join(paths_anchor, &sub);
                if let Some(hit) = probe_js_ts_candidates(&joined, known_files) {
                    return ResolvedImport {
                        specifier: specifier.to_string(),
                        target: Some(hit),
                        status: "resolved".to_string(),
                    };
                }
            }
            return ResolvedImport {
                specifier: specifier.to_string(),
                target: None,
                status: "unresolved".to_string(),
            };
        }

        if let Some(base_url) = &cfg.base_url_rel {
            if !specifier.starts_with("node:") {
                let joined = posix_join(base_url, specifier);
                if let Some(hit) = probe_js_ts_candidates(&joined, known_files) {
                    return ResolvedImport {
                        specifier: specifier.to_string(),
                        target: Some(hit),
                        status: "resolved".to_string(),
                    };
                }
            }
        }
    }

    ResolvedImport {
        specifier: specifier.to_string(),
        target: None,
        status: "external".to_string(),
    }
}

fn resolve_python_import(
    importer_rel: &str,
    specifier: &str,
    known_files: &HashSet<String>,
) -> ResolvedImport {
    if specifier.starts_with('.') {
        let dots = specifier.bytes().take_while(|&b| b == b'.').count();
        let rest = &specifier[dots..];
        let mut dir = posix_dirname(importer_rel);
        for _ in 1..dots {
            if dir.is_empty() {
                return ResolvedImport {
                    specifier: specifier.to_string(),
                    target: None,
                    status: "unresolved".to_string(),
                };
            }
            dir = posix_dirname(&dir);
        }
        let mod_path = rest.replace('.', "/");
        let base = if mod_path.is_empty() {
            dir
        } else {
            posix_join(&dir, &mod_path)
        };
        let py_cand = if base.is_empty() {
            String::new()
        } else {
            format!("{base}.py")
        };
        let init_cand = if base.is_empty() {
            "__init__.py".to_string()
        } else {
            format!("{base}/__init__.py")
        };
        if !py_cand.is_empty() && known_files.contains(&py_cand) {
            return ResolvedImport {
                specifier: specifier.to_string(),
                target: Some(py_cand),
                status: "resolved".to_string(),
            };
        }
        if known_files.contains(&init_cand) {
            return ResolvedImport {
                specifier: specifier.to_string(),
                target: Some(init_cand),
                status: "resolved".to_string(),
            };
        }
        return ResolvedImport {
            specifier: specifier.to_string(),
            target: None,
            status: "unresolved".to_string(),
        };
    }

    let mod_path = specifier.replace('.', "/");
    let py_cand = format!("{mod_path}.py");
    let init_cand = format!("{mod_path}/__init__.py");
    if known_files.contains(&py_cand) {
        return ResolvedImport {
            specifier: specifier.to_string(),
            target: Some(py_cand),
            status: "resolved".to_string(),
        };
    }
    if known_files.contains(&init_cand) {
        return ResolvedImport {
            specifier: specifier.to_string(),
            target: Some(init_cand),
            status: "resolved".to_string(),
        };
    }

    ResolvedImport {
        specifier: specifier.to_string(),
        target: None,
        status: "external".to_string(),
    }
}

fn find_rust_crate_src(importer_rel: &str, known_files: &HashSet<String>) -> String {
    let mut dir = posix_dirname(importer_rel);
    loop {
        let lib_cand = if dir.is_empty() {
            "lib.rs".to_string()
        } else {
            format!("{dir}/lib.rs")
        };
        let main_cand = if dir.is_empty() {
            "main.rs".to_string()
        } else {
            format!("{dir}/main.rs")
        };
        if known_files.contains(&lib_cand) || known_files.contains(&main_cand) {
            return dir;
        }
        if dir.is_empty() {
            break;
        }
        dir = posix_dirname(&dir);
    }
    "src".to_string()
}

fn probe_rust_segments(
    base_dir: &str,
    segments: &[&str],
    known_files: &HashSet<String>,
) -> Option<String> {
    // Try progressively shorter prefixes (e.g., `commands::graph::generate_graph` -> `commands/graph.rs`)
    for end in (1..=segments.len()).rev() {
        let sub = segments[..end].join("/");
        let joined = posix_join(base_dir, &sub);
        if !is_rel_contained(&joined) {
            continue;
        }
        let rs_cand = format!("{joined}.rs");
        let mod_cand = format!("{joined}/mod.rs");
        if known_files.contains(&rs_cand) {
            return Some(rs_cand);
        }
        if known_files.contains(&mod_cand) {
            return Some(mod_cand);
        }
    }
    None
}

fn resolve_rust_import(
    importer_rel: &str,
    specifier: &str,
    known_files: &HashSet<String>,
) -> ResolvedImport {
    if let Some(mod_name) = specifier.strip_prefix("mod::") {
        let dir = posix_dirname(importer_rel);
        let stem = Path::new(importer_rel)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        let mut bases = vec![dir.clone()];
        if !stem.is_empty() && stem != "mod" && stem != "lib" && stem != "main" {
            bases.push(posix_join(&dir, stem));
        }
        for b in bases {
            if let Some(hit) = probe_rust_segments(&b, &[mod_name], known_files) {
                return ResolvedImport {
                    specifier: specifier.to_string(),
                    target: Some(hit),
                    status: "resolved".to_string(),
                };
            }
        }
        return ResolvedImport {
            specifier: specifier.to_string(),
            target: None,
            status: "unresolved".to_string(),
        };
    }

    let parts: Vec<&str> = specifier.split("::").collect();
    if parts.first() == Some(&"crate") {
        let crate_src = find_rust_crate_src(importer_rel, known_files);
        if parts.len() > 1 {
            if let Some(hit) = probe_rust_segments(&crate_src, &parts[1..], known_files) {
                return ResolvedImport {
                    specifier: specifier.to_string(),
                    target: Some(hit),
                    status: "resolved".to_string(),
                };
            }
        }
        return ResolvedImport {
            specifier: specifier.to_string(),
            target: None,
            status: "unresolved".to_string(),
        };
    }

    if parts.first() == Some(&"self") {
        let dir = posix_dirname(importer_rel);
        if parts.len() > 1 {
            if let Some(hit) = probe_rust_segments(&dir, &parts[1..], known_files) {
                return ResolvedImport {
                    specifier: specifier.to_string(),
                    target: Some(hit),
                    status: "resolved".to_string(),
                };
            }
        }
        return ResolvedImport {
            specifier: specifier.to_string(),
            target: None,
            status: "unresolved".to_string(),
        };
    }

    if parts.first() == Some(&"super") {
        let file_name = importer_rel.rsplit('/').next().unwrap_or(importer_rel);
        if matches!(file_name, "lib.rs" | "main.rs") {
            return ResolvedImport {
                specifier: specifier.to_string(),
                target: None,
                status: "unresolved".to_string(),
            };
        }
        let is_mod_rs = file_name == "mod.rs";
        let mut dir = posix_dirname(importer_rel);
        let mut idx = 0;
        let mut step = 0;
        while idx < parts.len() && parts[idx] == "super" {
            if is_mod_rs || step > 0 {
                if dir.is_empty() {
                    return ResolvedImport {
                        specifier: specifier.to_string(),
                        target: None,
                        status: "unresolved".to_string(),
                    };
                }
                dir = posix_dirname(&dir);
            }
            step += 1;
            idx += 1;
        }
        if idx < parts.len() {
            if let Some(hit) = probe_rust_segments(&dir, &parts[idx..], known_files) {
                return ResolvedImport {
                    specifier: specifier.to_string(),
                    target: Some(hit),
                    status: "resolved".to_string(),
                };
            }
        }
        return ResolvedImport {
            specifier: specifier.to_string(),
            target: None,
            status: "unresolved".to_string(),
        };
    }

    ResolvedImport {
        specifier: specifier.to_string(),
        target: None,
        status: "external".to_string(),
    }
}

fn load_go_mod_module(canonical_root: &Path) -> Option<String> {
    let go_mod = canonical_root.join("go.mod");
    if !is_safe_regular_file(canonical_root, &go_mod) {
        return None;
    }
    let raw = fs::read_to_string(&go_mod).ok()?;
    let content = strip_utf8_bom(&raw);
    for line in content.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("module ") {
            let mod_name = rest.trim().trim_matches('"');
            if !mod_name.is_empty() {
                return Some(mod_name.to_string());
            }
        }
    }
    None
}

fn find_go_pkg_file(pkg_dir_rel: &str, known_files: &HashSet<String>) -> Option<String> {
    let prefix = if pkg_dir_rel.is_empty() || pkg_dir_rel == "." {
        String::new()
    } else {
        format!("{pkg_dir_rel}/")
    };
    let mut candidates: Vec<&String> = known_files
        .iter()
        .filter(|f| {
            f.ends_with(".go")
                && !f.ends_with("_test.go")
                && if prefix.is_empty() {
                    !f.contains('/')
                } else {
                    f.starts_with(&prefix) && !f[prefix.len()..].contains('/')
                }
        })
        .collect();
    candidates.sort_by(|a, b| cmp_utf16(a, b));
    candidates.first().map(|s| (*s).clone())
}

fn resolve_go_import(
    importer_rel: &str,
    specifier: &str,
    known_files: &HashSet<String>,
    go_module: Option<&str>,
) -> ResolvedImport {
    if specifier.starts_with("./") || specifier.starts_with("../") {
        let dir = posix_dirname(importer_rel);
        let joined = posix_join(&dir, specifier);
        if is_rel_contained(&joined) {
            if let Some(hit) = find_go_pkg_file(&joined, known_files) {
                return ResolvedImport {
                    specifier: specifier.to_string(),
                    target: Some(hit),
                    status: "resolved".to_string(),
                };
            }
        }
        return ResolvedImport {
            specifier: specifier.to_string(),
            target: None,
            status: "unresolved".to_string(),
        };
    }

    if let Some(mod_name) = go_module {
        if let Some(sub) = specifier.strip_prefix(&format!("{mod_name}/")) {
            let norm = posix_normalize(sub);
            if is_rel_contained(&norm) {
                if let Some(hit) = find_go_pkg_file(&norm, known_files) {
                    return ResolvedImport {
                        specifier: specifier.to_string(),
                        target: Some(hit),
                        status: "resolved".to_string(),
                    };
                }
            }
            return ResolvedImport {
                specifier: specifier.to_string(),
                target: None,
                status: "unresolved".to_string(),
            };
        }
    }

    ResolvedImport {
        specifier: specifier.to_string(),
        target: None,
        status: "external".to_string(),
    }
}

// ── Cycle Detection (Tarjan SCC + Canonical Start-Bounded DFS) ───────────────

fn detect_canonical_cycles(nodes: &[GraphNode], edges: &[GraphEdge]) -> Vec<Vec<String>> {
    let mut adj: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for node in nodes {
        adj.entry(node.file_path.clone()).or_default();
    }
    for edge in edges {
        if edge.resolved {
            if let Some(to) = &edge.to {
                adj.entry(edge.from.clone()).or_default().insert(to.clone());
            }
        }
    }

    let node_list: Vec<String> = adj.keys().cloned().collect();
    let idx_map: HashMap<String, usize> = node_list
        .iter()
        .enumerate()
        .map(|(i, s)| (s.clone(), i))
        .collect();
    let n = node_list.len();
    let adj_idx: Vec<Vec<usize>> = node_list
        .iter()
        .map(|u| {
            adj.get(u)
                .map(|nbrs| {
                    nbrs.iter()
                        .filter_map(|v| idx_map.get(v).copied())
                        .collect()
                })
                .unwrap_or_default()
        })
        .collect();

    // Iterative/recursive Tarjan SCC (bounded cleanly)
    struct Tarjan<'a> {
        adj: &'a [Vec<usize>],
        index: usize,
        indices: Vec<Option<usize>>,
        lowlink: Vec<usize>,
        on_stack: Vec<bool>,
        stack: Vec<usize>,
        scc_id: Vec<usize>,
        scc_sizes: Vec<usize>,
    }

    impl<'a> Tarjan<'a> {
        fn strongconnect(&mut self, v: usize) {
            self.indices[v] = Some(self.index);
            self.lowlink[v] = self.index;
            self.index += 1;
            self.stack.push(v);
            self.on_stack[v] = true;

            for &w in &self.adj[v] {
                if self.indices[w].is_none() {
                    self.strongconnect(w);
                    self.lowlink[v] = self.lowlink[v].min(self.lowlink[w]);
                } else if self.on_stack[w] {
                    self.lowlink[v] = self.lowlink[v].min(self.indices[w].unwrap());
                }
            }

            if Some(self.lowlink[v]) == self.indices[v] {
                let id = self.scc_sizes.len();
                let mut sz = 0usize;
                while let Some(w) = self.stack.pop() {
                    self.on_stack[w] = false;
                    self.scc_id[w] = id;
                    sz += 1;
                    if w == v {
                        break;
                    }
                }
                self.scc_sizes.push(sz);
            }
        }
    }

    let mut tarjan = Tarjan {
        adj: &adj_idx,
        index: 0,
        indices: vec![None; n],
        lowlink: vec![0; n],
        on_stack: vec![false; n],
        stack: Vec::new(),
        scc_id: vec![0; n],
        scc_sizes: Vec::new(),
    };
    for v in 0..n {
        if tarjan.indices[v].is_none() {
            tarjan.strongconnect(v);
        }
    }

    let mut canonical_cycles: BTreeSet<Vec<String>> = BTreeSet::new();

    for start in 0..n {
        if canonical_cycles.len() >= MAX_CYCLES {
            break;
        }
        let has_self_loop = adj_idx[start].contains(&start);
        let in_nontrivial_scc = tarjan.scc_sizes[tarjan.scc_id[start]] > 1;
        if !has_self_loop && !in_nontrivial_scc {
            continue;
        }

        if has_self_loop {
            canonical_cycles.insert(vec![node_list[start].clone(), node_list[start].clone()]);
        }

        if !in_nontrivial_scc {
            continue;
        }

        let target_scc = tarjan.scc_id[start];
        let mut path = vec![start];
        let mut in_path = vec![false; n];
        in_path[start] = true;
        let mut steps = 0usize;

        #[allow(clippy::too_many_arguments)]
        fn dfs_cycles(
            start: usize,
            curr: usize,
            target_scc: usize,
            adj_idx: &[Vec<usize>],
            scc_id: &[usize],
            node_list: &[String],
            path: &mut Vec<usize>,
            in_path: &mut [bool],
            steps: &mut usize,
            out: &mut BTreeSet<Vec<String>>,
        ) {
            if out.len() >= MAX_CYCLES || *steps >= MAX_CYCLE_STEPS_PER_START {
                return;
            }
            *steps += 1;
            for &next in &adj_idx[curr] {
                if out.len() >= MAX_CYCLES || *steps >= MAX_CYCLE_STEPS_PER_START {
                    return;
                }
                if next == start {
                    if path.len() > 1 {
                        let mut cyc: Vec<String> =
                            path.iter().map(|&idx| node_list[idx].clone()).collect();
                        cyc.push(node_list[start].clone());
                        out.insert(cyc);
                    }
                } else if next > start && scc_id[next] == target_scc && !in_path[next] {
                    in_path[next] = true;
                    path.push(next);
                    dfs_cycles(
                        start, next, target_scc, adj_idx, scc_id, node_list, path, in_path, steps,
                        out,
                    );
                    path.pop();
                    in_path[next] = false;
                }
            }
        }

        dfs_cycles(
            start,
            start,
            target_scc,
            &adj_idx,
            &tarjan.scc_id,
            &node_list,
            &mut path,
            &mut in_path,
            &mut steps,
            &mut canonical_cycles,
        );
    }

    canonical_cycles.into_iter().collect()
}

// ── Public Entrypoint ────────────────────────────────────────────────────────

pub fn generate_graph(path: &str) -> Result<String> {
    if path.is_empty() || path.contains('\0') {
        bail!("Security Violation: Invalid graph target path.");
    }

    let raw_root = strip_verbatim_prefix(Path::new(path));
    if !raw_root.exists() {
        bail!("Target path does not exist: {}", raw_root.display());
    }
    if !raw_root.is_dir() {
        bail!("Target path is not a directory: {}", raw_root.display());
    }

    let canonical_root = strip_verbatim_prefix(
        &raw_root
            .canonicalize()
            .with_context(|| format!("Failed to resolve target directory: {path}"))?,
    );

    let root_gitignore_path = canonical_root.join(".gitignore");
    let root_gitignore_safe = is_safe_regular_file(&canonical_root, &root_gitignore_path);

    let mut walker_builder = WalkBuilder::new(&canonical_root);
    walker_builder
        .standard_filters(false)
        .git_ignore(root_gitignore_safe)
        .require_git(false)
        .parents(false)
        .hidden(false)
        .follow_links(false)
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            if entry.file_type().is_some_and(|ft| ft.is_symlink()) {
                return false;
            }
            let name = entry.file_name().to_str().unwrap_or("");
            if is_windows_reserved_name(name) {
                return false;
            }
            if entry.file_type().is_some_and(|ft| ft.is_dir())
                && (EXCLUDED_DIRS.contains(&name) || name.starts_with('.'))
            {
                return false;
            }
            true
        });

    let mut discovered_files: Vec<(String, PathBuf, String)> = Vec::new();

    for result in walker_builder.build() {
        let entry = match result {
            Ok(e) => e,
            Err(_) => continue,
        };
        let p = entry.path();
        if entry.depth() == 0 {
            continue;
        }
        // Strict symlink rejection & canonical root containment
        let sym_meta = match fs::symlink_metadata(p) {
            Ok(m) => m,
            Err(_) => continue,
        };
        if sym_meta.file_type().is_symlink() || !sym_meta.file_type().is_file() {
            continue;
        }
        if assert_within_root(&canonical_root, p).is_err() {
            continue;
        }

        let ext_lower = p
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !is_supported_ext(&ext_lower) {
            continue;
        }

        if let Some(rel_posix) = rel_posix_from_root(&canonical_root, p) {
            // Double-check no excluded component in relative path
            if rel_posix
                .split('/')
                .any(|seg| EXCLUDED_DIRS.contains(&seg) || is_windows_reserved_name(seg))
            {
                continue;
            }
            discovered_files.push((rel_posix, p.to_path_buf(), ext_lower));
        }
    }

    discovered_files.sort_by(|a, b| cmp_utf16(&a.0, &b.0));

    let known_files: HashSet<String> = discovered_files.iter().map(|(r, _, _)| r.clone()).collect();
    let go_module = load_go_mod_module(&canonical_root);
    let mut ts_config_cache: HashMap<String, Option<TsConfig>> = HashMap::new();

    let mut nodes: Vec<GraphNode> = Vec::with_capacity(discovered_files.len());
    let mut all_edges: BTreeSet<GraphEdge> = BTreeSet::new();
    let mut all_diagnostics: BTreeSet<GraphDiagnostic> = BTreeSet::new();

    for (rel_path, abs_path, ext_lower) in &discovered_files {
        let file_len = fs::metadata(abs_path).map(|m| m.len()).unwrap_or(0);
        let file_name = abs_path.file_name().and_then(|s| s.to_str()).unwrap_or("");

        let extracted = if file_len > MAX_FILE_BYTES {
            let lang = match ext_lower.as_str() {
                "ts" | "tsx" | "mts" | "cts" => "typescript",
                "py" => "python",
                "rs" => "rust",
                "go" => "go",
                _ => "javascript",
            };
            ExtractedRaw {
                language: lang.to_string(),
                imports: Vec::new(),
                exports: Vec::new(),
                functions: Vec::new(),
                parse_errors: vec![format!(
                    "Skipped oversized file ({file_len} bytes exceeds {MAX_FILE_BYTES} byte limit)"
                )],
            }
        } else {
            match fs::read_to_string(abs_path) {
                Ok(source_text) => {
                    if is_js_ts_ext(ext_lower) {
                        extract_js_ts(file_name, ext_lower, &source_text)
                    } else if ext_lower == "py" {
                        extract_python(&source_text)
                    } else if ext_lower == "rs" {
                        extract_rust(&source_text)
                    } else {
                        extract_go(&source_text)
                    }
                }
                Err(err) => ExtractedRaw {
                    language: "unknown".to_string(),
                    imports: Vec::new(),
                    exports: Vec::new(),
                    functions: Vec::new(),
                    parse_errors: vec![format!("Failed to read UTF-8 file: {err}")],
                },
            }
        };

        for msg in &extracted.parse_errors {
            all_diagnostics.insert(GraphDiagnostic {
                file_path: rel_path.clone(),
                message: msg.clone(),
            });
        }

        let ts_cfg = if is_js_ts_ext(ext_lower) {
            find_ts_config_for_file(&canonical_root, rel_path, &mut ts_config_cache)
        } else {
            None
        };

        let mut resolved_set: BTreeSet<ResolvedImport> = BTreeSet::new();
        for spec in &extracted.imports {
            let resolved = if is_js_ts_ext(ext_lower) {
                resolve_js_ts_import(rel_path, spec, &known_files, ts_cfg.as_ref())
            } else if ext_lower == "py" {
                resolve_python_import(rel_path, spec, &known_files)
            } else if ext_lower == "rs" {
                resolve_rust_import(rel_path, spec, &known_files)
            } else {
                resolve_go_import(rel_path, spec, &known_files, go_module.as_deref())
            };

            let kind = if resolved.status == "resolved" {
                "internal"
            } else if resolved.status == "unresolved" {
                "unresolved"
            } else {
                "external"
            };

            all_edges.insert(GraphEdge {
                from: rel_path.clone(),
                to: resolved.target.clone(),
                specifier: spec.clone(),
                kind: kind.to_string(),
                resolved: resolved.status == "resolved",
            });
            resolved_set.insert(resolved);
        }

        nodes.push(GraphNode {
            file_path: rel_path.clone(),
            language: extracted.language,
            imports: extracted.imports,
            exports: extracted.exports,
            functions: extracted.functions,
            resolved_imports: resolved_set.into_iter().collect(),
            parse_errors: extracted.parse_errors,
        });
    }

    let edges: Vec<GraphEdge> = all_edges.into_iter().collect();
    let cycles = detect_canonical_cycles(&nodes, &edges);
    let diagnostics: Vec<GraphDiagnostic> = all_diagnostics.into_iter().collect();

    let graph = SemanticGraph {
        nodes,
        edges,
        cycles,
        diagnostics,
    };
    let json = serde_json::to_string(&graph)?;

    // Ensure .tribunal/graph.json is strictly contained and symlink-free before atomic write
    let tribunal_dir = canonical_root.join(".tribunal");
    let graph_file_target = tribunal_dir.join("graph.json");
    assert_within_root(&canonical_root, &graph_file_target)?;
    if !tribunal_dir.exists() {
        fs::create_dir_all(&tribunal_dir)?;
    }
    assert_within_root(&canonical_root, &graph_file_target)?;
    write_file_atomic(&graph_file_target, json.as_bytes(), None)?;

    let graph_path_posix = normalize_posix_str(&graph_file_target.to_string_lossy());
    let output = serde_json::json!({
        "success": true,
        "nodes": graph.nodes.len(),
        "edges": graph.edges.len(),
        "cycles": graph.cycles.len(),
        "parse_errors": graph.diagnostics.len(),
        "partial": !graph.diagnostics.is_empty(),
        "graph_path": graph_path_posix,
        "engine": "rust-native"
    });

    Ok(serde_json::to_string(&output)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fresh_temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tk_graph_{}_{}_{}",
            label,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_generate_graph_with_sample_files() {
        let temp_dir = fresh_temp_dir("sample");
        let sample_ts = temp_dir.join("service.ts");
        let code = r#"
            import { db } from "./db";
            export function handleService() {
                return 42;
            }
            function internalHelper() {}
        "#;
        fs::write(&sample_ts, code).unwrap();

        let res_json = generate_graph(temp_dir.to_str().unwrap()).unwrap();
        let res: serde_json::Value = serde_json::from_str(&res_json).unwrap();

        assert_eq!(res["success"], true);
        assert_eq!(res["nodes"], 1);
        assert_eq!(res["engine"], "rust-native");

        let graph_file = temp_dir.join(".tribunal").join("graph.json");
        assert!(graph_file.exists());

        let graph_content = fs::read_to_string(&graph_file).unwrap();
        let graph: SemanticGraph = serde_json::from_str(&graph_content).unwrap();

        assert_eq!(graph.nodes.len(), 1);
        let node = &graph.nodes[0];
        assert_eq!(node.file_path, "service.ts");
        assert!(node.imports.contains(&"./db".to_string()));
        assert!(node.exports.contains(&"handleService".to_string()));
        assert!(node.functions.contains(&"handleService".to_string()));
        assert!(node.functions.contains(&"internalHelper".to_string()));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_generate_graph_empty_directory() {
        let temp_dir = fresh_temp_dir("empty");

        let res_json = generate_graph(temp_dir.to_str().unwrap()).unwrap();
        let res: serde_json::Value = serde_json::from_str(&res_json).unwrap();

        assert_eq!(res["success"], true);
        assert_eq!(res["nodes"], 0);
        assert_eq!(res["edges"], 0);
        assert_eq!(res["cycles"], 0);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_full_ast_cjs_dynamic_reexports_ts_and_resolution() {
        let temp_dir = fresh_temp_dir("parity");
        fs::create_dir_all(temp_dir.join("src/shared")).unwrap();
        fs::create_dir_all(temp_dir.join("src/sub")).unwrap();
        fs::create_dir_all(temp_dir.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(temp_dir.join(".agent")).unwrap();
        fs::create_dir_all(temp_dir.join("target/debug")).unwrap();

        fs::write(
            temp_dir.join("tsconfig.json"),
            r#"{
              // JSONC comment
              "compilerOptions": {
                "baseUrl": ".",
                "paths": {
                  "@shared/*": ["src/shared/*"],
                },
              },
            }"#,
        )
        .unwrap();

        fs::write(
            temp_dir.join("node_modules/pkg/index.js"),
            "export function vendor() {}",
        )
        .unwrap();
        fs::write(
            temp_dir.join(".agent/internal.js"),
            "export function internal() {}",
        )
        .unwrap();
        fs::write(
            temp_dir.join("target/debug/out.js"),
            "export function compiled() {}",
        )
        .unwrap();

        fs::write(
            temp_dir.join("src/shared/alpha.ts"),
            "export const A = 1;\n",
        )
        .unwrap();
        fs::write(
            temp_dir.join("src/shared/index.ts"),
            "export const B = 2;\n",
        )
        .unwrap();
        fs::write(temp_dir.join("src/sub/card.tsx"), "export const C = 3;\n").unwrap();
        fs::write(
            temp_dir.join("src/cjs_all.cjs"),
            r#"
                const a = require('./shared/alpha');
                const b = require( './sub/card' );
                require('./side-effect');
                function internalFn() {}
                exports.alpha = 1;
                exports.beta = function betaImpl() {};
                module.exports = { a, nested: { k: 1 }, gamma: internalFn };
            "#,
        )
        .unwrap();
        fs::write(
            temp_dir.join("src/entry.mts"),
            r#"
                import type { A } from '@shared/alpha';
                import { B } from './shared';
                import legacy = require('./cjs_all.cjs');
                export * from './shared/alpha';
                export { C as CardComponent } from './sub/card';
                const localArrow = (x: number) => x + 1;
                export const publicArrow = async () => import('./sub/card');
                export const url = 'https://example.com/a//b';
                export const doc = "import('fake-dep'); require('./nope');";
            "#,
        )
        .unwrap();

        let res_json = generate_graph(temp_dir.to_str().unwrap()).unwrap();
        let res: serde_json::Value = serde_json::from_str(&res_json).unwrap();
        assert_eq!(res["success"], true);
        assert_eq!(res["nodes"], 5);

        let graph_content =
            fs::read_to_string(temp_dir.join(".tribunal").join("graph.json")).unwrap();
        let graph: SemanticGraph = serde_json::from_str(&graph_content).unwrap();

        let entry = graph
            .nodes
            .iter()
            .find(|n| n.file_path == "src/entry.mts")
            .unwrap();
        assert!(entry.imports.contains(&"@shared/alpha".to_string()));
        assert!(entry.imports.contains(&"./shared".to_string()));
        assert!(entry.imports.contains(&"./cjs_all.cjs".to_string()));
        assert!(entry.imports.contains(&"./sub/card".to_string()));
        assert!(!entry.imports.contains(&"fake-dep".to_string()));
        assert!(!entry.imports.contains(&"./nope".to_string()));
        assert!(entry.exports.contains(&"*".to_string()));
        assert!(entry.exports.contains(&"CardComponent".to_string()));
        assert!(entry.exports.contains(&"publicArrow".to_string()));
        assert!(entry.functions.contains(&"localArrow".to_string()));
        assert!(entry.functions.contains(&"publicArrow".to_string()));

        assert!(entry.resolved_imports.iter().any(|r| {
            r.specifier == "@shared/alpha"
                && r.target.as_deref() == Some("src/shared/alpha.ts")
                && r.status == "resolved"
        }));
        assert!(entry.resolved_imports.iter().any(|r| {
            r.specifier == "./shared"
                && r.target.as_deref() == Some("src/shared/index.ts")
                && r.status == "resolved"
        }));

        let cjs = graph
            .nodes
            .iter()
            .find(|n| n.file_path == "src/cjs_all.cjs")
            .unwrap();
        for exp in ["a", "alpha", "beta", "gamma", "nested"] {
            assert!(cjs.exports.contains(&exp.to_string()), "missing {exp}");
        }
        assert!(cjs.functions.contains(&"betaImpl".to_string()));
        assert!(cjs.functions.contains(&"internalFn".to_string()));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_cycles_malformed_and_multilang() {
        let temp_dir = fresh_temp_dir("cycles_lang");
        fs::create_dir_all(temp_dir.join("src")).unwrap();

        fs::write(
            temp_dir.join("src/a.js"),
            "import { b } from './b.js';\nexport function a() { return b; }\n",
        )
        .unwrap();
        fs::write(
            temp_dir.join("src/b.js"),
            "import { a } from './a.js';\nexport const b = 1;\n",
        )
        .unwrap();
        fs::write(
            temp_dir.join("src/broken.ts"),
            "import { ok } from './a.js';\nexport function broken( { {\n",
        )
        .unwrap();
        fs::write(
            temp_dir.join("src/app.py"),
            "import os\nfrom .util import helper\ndef run():\n    return helper()\n",
        )
        .unwrap();
        fs::write(
            temp_dir.join("src/util.py"),
            "def helper():\n    return 1\n",
        )
        .unwrap();
        fs::write(
            temp_dir.join("src/main.go"),
            "package main\nimport \"fmt\"\nfunc RunMain() { fmt.Println() }\n",
        )
        .unwrap();
        fs::write(
            temp_dir.join("src/lib.rs"),
            "use serde::Serialize;\npub mod sub;\npub fn serve() {}\n",
        )
        .unwrap();

        let res_json = generate_graph(temp_dir.to_str().unwrap()).unwrap();
        let res: serde_json::Value = serde_json::from_str(&res_json).unwrap();
        assert_eq!(res["success"], true);
        assert!(res["parse_errors"].as_u64().unwrap() >= 1);

        let graph_content =
            fs::read_to_string(temp_dir.join(".tribunal").join("graph.json")).unwrap();
        let graph: SemanticGraph = serde_json::from_str(&graph_content).unwrap();

        assert!(graph.cycles.contains(&vec![
            "src/a.js".to_string(),
            "src/b.js".to_string(),
            "src/a.js".to_string()
        ]));
        let broken = graph
            .nodes
            .iter()
            .find(|n| n.file_path == "src/broken.ts")
            .unwrap();
        assert!(!broken.parse_errors.is_empty());
        assert!(broken.imports.contains(&"./a.js".to_string()));

        let py = graph
            .nodes
            .iter()
            .find(|n| n.file_path == "src/app.py")
            .unwrap();
        assert!(py.imports.contains(&"os".to_string()));
        assert!(py.imports.contains(&".util".to_string()));
        assert!(py.functions.contains(&"run".to_string()));
        assert!(py
            .resolved_imports
            .iter()
            .any(|r| r.specifier == ".util" && r.target.as_deref() == Some("src/util.py")));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_gitignore_without_git_dir() {
        let temp_dir = fresh_temp_dir("gitignore");
        fs::write(temp_dir.join(".gitignore"), "ignored_dir/\n*.gen.ts\n").unwrap();
        fs::create_dir_all(temp_dir.join("ignored_dir")).unwrap();
        fs::write(
            temp_dir.join("ignored_dir/skip.ts"),
            "export const x = 1;\n",
        )
        .unwrap();
        fs::write(temp_dir.join("skip.gen.ts"), "export const y = 2;\n").unwrap();
        fs::write(temp_dir.join("keep.ts"), "export const z = 3;\n").unwrap();

        let res_json = generate_graph(temp_dir.to_str().unwrap()).unwrap();
        let res: serde_json::Value = serde_json::from_str(&res_json).unwrap();
        assert_eq!(res["nodes"], 1);

        let graph_content =
            fs::read_to_string(temp_dir.join(".tribunal").join("graph.json")).unwrap();
        let graph: SemanticGraph = serde_json::from_str(&graph_content).unwrap();
        assert_eq!(graph.nodes[0].file_path, "keep.ts");

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_d1_rust_parity_fixes_and_recovery() {
        let temp_dir = fresh_temp_dir("d1_parity");
        fs::create_dir_all(temp_dir.join("packages/core")).unwrap();
        fs::create_dir_all(temp_dir.join("apps/web/src")).unwrap();
        fs::create_dir_all(temp_dir.join("src/pkg")).unwrap();

        // tsconfig extends without baseUrl anchor
        fs::write(
            temp_dir.join("tsconfig.base.json"),
            r#"{ "compilerOptions": { "paths": { "@core/*": ["packages/core/*"] } } }"#,
        )
        .unwrap();
        fs::write(
            temp_dir.join("apps/web/tsconfig.json"),
            r#"{ "extends": "../../tsconfig.base.json" }"#,
        )
        .unwrap();
        fs::write(
            temp_dir.join("packages/core/util.ts"),
            "export const util = 1;\n",
        )
        .unwrap();
        fs::write(
            temp_dir.join("apps/web/src/app.ts"),
            "\u{FEFF}import { util } from '@core/util';\nexport const run = () => util;\n",
        )
        .unwrap();

        // Root '.' import probing root index.ts
        fs::write(temp_dir.join("index.ts"), "export const rootExport = 1;\n").unwrap();
        fs::write(
            temp_dir.join("root_caller.js"),
            "import { rootExport } from '.';\nexport const v = rootExport;\n",
        )
        .unwrap();

        // Python from . import sib (+ multiline)
        fs::write(temp_dir.join("src/pkg/__init__.py"), "").unwrap();
        fs::write(
            temp_dir.join("src/pkg/sib_a.py"),
            "def fa():\n    return 1\n",
        )
        .unwrap();
        fs::write(
            temp_dir.join("src/pkg/sib_b.py"),
            "def fb():\n    return 2\n",
        )
        .unwrap();
        fs::write(
            temp_dir.join("src/pkg/entry.py"),
            "\u{FEFF}from . import sib_a\nfrom . import (\n    sib_b as b_alias,\n)\n",
        )
        .unwrap();

        // Rust pub const unsafe fn, pub static mut, non-mod.rs super::
        fs::write(
            temp_dir.join("src/lib.rs"),
            "pub const unsafe fn compute() -> u32 { 1 }\npub static mut COUNT: usize = 0;\npub mod sub_mod;\n",
        )
        .unwrap();
        fs::write(
            temp_dir.join("src/sub_mod.rs"),
            "use super::helper_mod::help;\npub const fn local_const() -> u32 { help() }\n",
        )
        .unwrap();
        fs::write(
            temp_dir.join("src/helper_mod.rs"),
            "pub fn help() -> u32 { 42 }\n",
        )
        .unwrap();

        // Go grouped const/var/type with newlines and expressions + multiline string
        fs::write(
            temp_dir.join("src/main.go"),
            "\u{FEFF}package main\nconst (\n    Alpha = 1 +\n        2\n    Beta, internalVal = 3, 4\n    Gamma = rune('a')\n)\n",
        )
        .unwrap();

        // Malformed JS with comment and multiline template literal before syntax error
        fs::write(
            temp_dir.join("src/malformed_tpl.js"),
            "// import fake from './fake'\nconst s = `\nexport function phantom() {}\nimport x from './nope'\n`;\nexport const realOk = 1;\nexport function broken( {\n",
        )
        .unwrap();

        generate_graph(temp_dir.to_str().unwrap()).unwrap();
        let graph_content =
            fs::read_to_string(temp_dir.join(".tribunal").join("graph.json")).unwrap();
        let graph: SemanticGraph = serde_json::from_str(&graph_content).unwrap();

        let web_app = graph
            .nodes
            .iter()
            .find(|n| n.file_path == "apps/web/src/app.ts")
            .unwrap();
        assert!(web_app
            .resolved_imports
            .iter()
            .any(|r| r.specifier == "@core/util"
                && r.target.as_deref() == Some("packages/core/util.ts")));

        let root_caller = graph
            .nodes
            .iter()
            .find(|n| n.file_path == "root_caller.js")
            .unwrap();
        assert!(root_caller
            .resolved_imports
            .iter()
            .any(|r| r.specifier == "." && r.target.as_deref() == Some("index.ts")));

        let py_entry = graph
            .nodes
            .iter()
            .find(|n| n.file_path == "src/pkg/entry.py")
            .unwrap();
        assert!(py_entry.imports.contains(&".sib_a".to_string()));
        assert!(py_entry.imports.contains(&".sib_b".to_string()));
        assert!(py_entry
            .resolved_imports
            .iter()
            .any(|r| r.target.as_deref() == Some("src/pkg/sib_a.py")));
        assert!(py_entry
            .resolved_imports
            .iter()
            .any(|r| r.target.as_deref() == Some("src/pkg/sib_b.py")));

        let rs_lib = graph
            .nodes
            .iter()
            .find(|n| n.file_path == "src/lib.rs")
            .unwrap();
        assert!(rs_lib.exports.contains(&"compute".to_string()));
        assert!(rs_lib.exports.contains(&"COUNT".to_string()));
        assert!(!rs_lib.exports.contains(&"fn".to_string()));
        assert!(!rs_lib.exports.contains(&"unsafe".to_string()));
        assert!(!rs_lib.exports.contains(&"mut".to_string()));
        assert!(rs_lib.functions.contains(&"compute".to_string()));

        let rs_sub = graph
            .nodes
            .iter()
            .find(|n| n.file_path == "src/sub_mod.rs")
            .unwrap();
        assert!(rs_sub.exports.contains(&"local_const".to_string()));
        assert!(rs_sub
            .resolved_imports
            .iter()
            .any(|r| r.specifier == "super::helper_mod::help"
                && r.target.as_deref() == Some("src/helper_mod.rs")));

        let go_main = graph
            .nodes
            .iter()
            .find(|n| n.file_path == "src/main.go")
            .unwrap();
        assert!(go_main.exports.contains(&"Alpha".to_string()));
        assert!(go_main.exports.contains(&"Beta".to_string()));
        assert!(go_main.exports.contains(&"Gamma".to_string()));

        let mal_tpl = graph
            .nodes
            .iter()
            .find(|n| n.file_path == "src/malformed_tpl.js")
            .unwrap();
        assert!(!mal_tpl.parse_errors.is_empty());
        assert!(mal_tpl.imports.is_empty());
        assert!(!mal_tpl.exports.contains(&"phantom".to_string()));
        assert!(mal_tpl.exports.contains(&"realOk".to_string()));

        let _ = fs::remove_dir_all(&temp_dir);
    }
}
