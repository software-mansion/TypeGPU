//! Emit virtual TypeScript in source order. Copy everything outside edits verbatim,
//! so TS still owns scope resolution, inference, completions and diagnostics.
use oxc_allocator::Allocator;
use oxc_ast::ast::*;
use oxc_ast_visit::{Visit, walk};
use oxc_parser::{Parser, Token, config::TokensParserConfig};
use oxc_span::{GetSpan, SourceType};
use oxc_syntax::scope::ScopeFlags;
use std::collections::HashMap;
use std::fmt::Write;

#[derive(Default)]
pub struct Output {
    pub text: String,
    // [virtual start, virtual length, original start, original length, kind]
    pub mappings: Vec<[usize; 5]>,
}

pub fn transform(source: &str) -> Output {
    let arena = Allocator::default();
    let parsed = Parser::new(&arena, source, SourceType::ts())
        .with_config(TokensParserConfig)
        .parse();
    let mut name = "__tgpu".to_owned();
    while source.contains(&name) {
        name.push('_');
    }
    let mut mapper = Mapper {
        source,
        tokens: &parsed.tokens,
        name,
        builtins: builtin_imports(&parsed.program),
        cursor: 0,
        gpu: false,
        infer_result: false,
        output: Output::default(),
    };
    // A fatal parse error leaves no AST. Pass through the original syntax for
    // TypeScript's recovery and diagnostics while the user is still typing.
    if !parsed.fatal_error {
        mapper.visit_program(&parsed.program);
    }
    let edited = mapper.cursor != 0;
    mapper.copy_to(source.len() as u32);
    if edited {
        // Appending leaves hashbangs, directives and leading comments intact.
        writeln!(
            mapper.output.text,
            "\nimport * as {} from '@typegpu/content-mapper';",
            mapper.name
        )
        .unwrap();
    }
    mapper.output
}

struct Mapper<'s> {
    source: &'s str,
    tokens: &'s [Token],
    name: String,
    builtins: HashMap<String, String>,
    cursor: usize,
    gpu: bool,
    infer_result: bool,
    output: Output,
}

impl Mapper<'_> {
    fn copy_to(&mut self, end: u32) {
        let end = end as usize;
        self.verbatim(self.cursor, end);
        self.cursor = end;
    }

    // Moved parameter spans can appear out of source order. The protocol
    // requires disjoint source ranges and monotonically ordered output only.
    fn verbatim(&mut self, start: usize, end: usize) {
        if start == end {
            return;
        }
        let len = end - start;
        self.output
            .mappings
            .push([self.output.text.len(), len, start, len, 0]);
        self.output.text.push_str(&self.source[start..end]);
    }

    fn helper(&mut self, start: u32, suffix: &str) {
        // The end of a mapped span is also a hover target. Keep the helper
        // identifier away from that boundary to avoid leaking its import.
        if self.cursor < start as usize {
            self.copy_to(start);
            self.output.text.push(' ');
        }
        self.output.text.push_str(&self.name);
        self.output.text.push_str(suffix);
    }

    fn wrap(&mut self, expr: &Expression, suffix: &str) {
        self.helper(expr.span().start, suffix);
        self.visit_expression(expr);
        self.copy_to(expr.span().end);
        self.output.text.push(')');
    }

    fn literal(&mut self, lit: &NumericLiteral) {
        // Match numericLiteralToSnippet, including 1.0, exponents and hex.
        let integer = lit.value.fract() == 0.0 && lit.value < 2f64.powi(63);
        let tag = if integer {
            "abstractInt"
        } else {
            "abstractFloat"
        };
        self.helper(lit.span.start, ".literal.");
        // Map the token to a real symbol. TS does not give numeric tokens a
        // quick info entry, even with an `as` assertion around the literal.
        self.output.mappings.push([
            self.output.text.len(),
            tag.len(),
            self.cursor,
            lit.span.size() as usize,
            1,
        ]);
        self.output.text.push_str(tag);
        self.cursor = lit.span.end as usize;
    }

    // A shell-less function is compiled once per argument tuple by TypeGPU.
    // Ask TS to instantiate the same body at each use, including across imports.
    // For example, double(x: number) becomes double<A extends number>(arg: A)
    // with a local x = materialize(arg). The latter matters for double(1.0).
    fn specialize(&mut self, params: &FormalParameters, body: &FunctionBody) {
        if !is_gpu(body)
            || params.rest.is_some()
            || params.items.iter().any(|p| {
                p.initializer.is_some() || p.optional || !p.pattern.is_binding_identifier()
            })
        {
            return;
        }
        let mut generic = Vec::new();
        for (index, p) in params.items.iter().enumerate() {
            let Some(annotation) = &p.type_annotation else {
                continue;
            };
            let ty = &annotation.type_annotation;
            if broad_parameter(ty, self.source) {
                generic.push((index, p.pattern.span(), ty.span()));
            }
        }
        if generic.is_empty() {
            return;
        }

        self.copy_to(params.span.start);
        self.output.text.push('<');
        for (i, _, ty) in &generic {
            write!(self.output.text, "{}T{i} extends ", self.name).unwrap();
            self.verbatim(ty.start as usize, ty.end as usize);
            self.output.text.push(',');
        }
        self.output.text.push('>');
        for (i, id, ty) in &generic {
            self.copy_to(id.start);
            write!(self.output.text, "{0}Arg{i}: {0}T{i}", self.name).unwrap();
            self.cursor = ty.end as usize;
        }
        self.copy_to(body.directives.last().unwrap().span.end);
        if !self.output.text.ends_with(';') {
            self.output.text.push(';');
        }
        for (i, id, _) in generic {
            self.output.text.push_str(" let ");
            self.verbatim(id.start as usize, id.end as usize);
            write!(
                self.output.text,
                " = {0}.materialize({0}Arg{i});",
                self.name
            )
            .unwrap();
        }
    }

    fn token_after(&self, left_end: u32) -> u32 {
        self.tokens[self
            .tokens
            .partition_point(|token| token.start() < left_end)]
        .start()
    }

    fn separator(&mut self, end: u32) {
        self.copy_to(self.token_after(end));
        self.cursor += 1; // '?' or ':'
        self.output.text.push(',');
    }

    fn operator(&mut self, left_end: u32, op: &str) {
        // Oxc stores the kind but no span on binary operators. Use the tokens
        // to retain comments, including ones containing the operator itself.
        let start = self.token_after(left_end);
        self.copy_to(left_end);
        self.output.text.push(',');
        self.copy_to(start);
        self.output.text.push('\'');
        self.copy_to(start + op.len() as u32);
        self.output.text.push_str("',");
    }

    fn binary(&mut self, left: &Expression, op: &str, right: &Expression) {
        self.helper(left.span().start, ".binary(");
        self.visit_expression(left);
        self.operator(left.span().end, op);
        self.visit_expression(right);
        self.copy_to(right.span().end);
        self.output.text.push(')');
    }
}

impl<'a> Visit<'a> for Mapper<'_> {
    fn visit_function_body(&mut self, body: &FunctionBody<'a>) {
        self.gpu = is_gpu(body);
        walk::walk_function_body(self, body);
    }

    fn visit_function(&mut self, function: &Function<'a>, flags: ScopeFlags) {
        let outer = std::mem::replace(&mut self.gpu, false);
        let infer_result =
            std::mem::replace(&mut self.infer_result, function.return_type.is_none());
        if function.type_parameters.is_none()
            && function.return_type.is_none()
            && let Some(body) = &function.body
        {
            self.specialize(&function.params, body);
        }
        walk::walk_function(self, function, flags);
        self.gpu = outer;
        self.infer_result = infer_result;
    }

    fn visit_arrow_function_expression(&mut self, arrow: &ArrowFunctionExpression<'a>) {
        let outer = std::mem::replace(&mut self.gpu, false);
        let infer_result = std::mem::replace(&mut self.infer_result, arrow.return_type.is_none());
        if arrow.type_parameters.is_none()
            && arrow.return_type.is_none()
            && let ArrowFunctionBody::FunctionBody(body) = &arrow.body
        {
            self.specialize(&arrow.params, body);
        }
        walk::walk_arrow_function_expression(self, arrow);
        self.gpu = outer;
        self.infer_result = infer_result;
    }

    fn visit_variable_declarator(&mut self, decl: &VariableDeclarator<'a>) {
        if self.gpu
            && decl.type_annotation.is_none()
            && let Some(init) = &decl.init
        {
            self.visit_binding_pattern(&decl.id);
            self.wrap(init, ".materialize(");
        } else {
            walk::walk_variable_declarator(self, decl);
        }
    }

    fn visit_return_statement(&mut self, ret: &ReturnStatement<'a>) {
        // A shell-less shader's result is concrete even if the caller uses
        // it in an expression without first assigning it to a variable.
        if self.gpu
            && self.infer_result
            && let Some(value) = &ret.argument
        {
            self.wrap(value, ".materialize(");
        } else {
            walk::walk_return_statement(self, ret);
        }
    }

    fn visit_ts_type(&mut self, _: &TSType<'a>) {}
    fn visit_property_key(&mut self, _: &PropertyKey<'a>) {}

    fn visit_expression(&mut self, expr: &Expression<'a>) {
        if !self.gpu {
            return walk::walk_expression(self, expr);
        }
        match expr {
            Expression::NumericLiteral(n) => self.literal(n),
            Expression::BinaryExpression(b) if !b.operator.is_keyword() => {
                self.binary(&b.left, b.operator.as_str(), &b.right);
            }
            Expression::LogicalExpression(b) if b.operator.as_str() != "??" => {
                self.binary(&b.left, b.operator.as_str(), &b.right);
            }
            Expression::UnaryExpression(u)
                if matches!(u.operator.as_str(), "-" | "+" | "!" | "~") =>
            {
                self.helper(u.span.start, ".unary('");
                self.copy_to(u.span.start + 1);
                self.output.text.push_str("', ");
                self.visit_expression(&u.argument);
                self.copy_to(u.span.end);
                self.output.text.push(')');
            }
            Expression::ConditionalExpression(c) => {
                self.helper(c.span.start, ".choose(");
                self.visit_expression(&c.test);
                self.separator(c.test.span().end);
                self.visit_expression(&c.consequent);
                self.separator(c.consequent.span().end);
                self.visit_expression(&c.alternate);
                self.copy_to(c.span.end);
                self.output.text.push(')');
            }
            Expression::AssignmentExpression(a) if a.operator.as_str() == "=" => {
                self.visit_assignment_target(&a.left);
                self.wrap(&a.right, ".store(");
            }
            Expression::AssignmentExpression(a) if a.operator.to_binary_operator().is_some() => {
                // Preserve assignment checking (including readonly and const).
                // The second reference is only used for typing, never executed.
                let lhs = a.left.span();
                self.copy_to(lhs.start);
                let start = self.output.text.len();
                self.visit_assignment_target(&a.left);
                self.copy_to(lhs.end);
                let op = a.operator.to_binary_operator().unwrap().as_str();
                let end = self.output.text.len();
                write!(self.output.text, " = {}.compound(", self.name).unwrap();
                self.output.text.extend_from_within(start..end);
                self.operator(lhs.end, op);
                self.cursor += 1; // '='
                self.visit_expression(&a.right);
                self.copy_to(a.span.end);
                self.output.text.push(')');
            }
            _ => walk::walk_expression(self, expr),
        }
    }

    fn visit_static_member_expression(&mut self, member: &StaticMemberExpression<'a>) {
        if self.gpu && member.property.name == "$" {
            self.wrap(&member.object, ".resource(");
        } else if self.gpu
            && matches!(
                member.property.name.as_str(),
                "x" | "y" | "z" | "w" | "r" | "g" | "b" | "a"
            )
        {
            self.wrap(&member.object, ".components(");
        } else {
            walk::walk_static_member_expression(self, member);
        }
    }

    fn visit_computed_member_expression(&mut self, member: &ComputedMemberExpression<'a>) {
        if self.gpu {
            self.wrap(&member.object, ".components(");
            // Keep literal tuple indices so TS can still check bounds.
            if !member.expression.is_number_literal() {
                self.visit_expression(&member.expression);
            }
        } else {
            walk::walk_computed_member_expression(self, member);
        }
    }

    fn visit_call_expression(&mut self, call: &CallExpression<'a>) {
        // A tgpu.fn shell lives *outside* its shader. Contextualize the
        // callback from the shell's schemas before TS checks its body.
        let shader_argument = match call.arguments.first() {
            Some(Argument::ArrowFunctionExpression(f)) => match &f.body {
                ArrowFunctionBody::FunctionBody(body) => is_gpu(body),
                _ => false,
            },
            Some(Argument::FunctionExpression(f)) => f.body.as_deref().is_some_and(is_gpu),
            _ => false,
        };
        if self.gpu || shader_argument {
            let builtin = match &call.callee {
                Expression::Identifier(id) => {
                    self.builtins.get(id.name.as_str()).map(String::as_str)
                }
                Expression::StaticMemberExpression(member)
                    if let Expression::Identifier(id) = &member.object
                        && self
                            .builtins
                            .get(id.name.as_str())
                            .is_some_and(|s| s == "*") =>
                {
                    Some(member.property.name.as_str())
                }
                _ => None,
            };
            if let Some(key) = builtin {
                let key = serde_json::to_string(key).unwrap();
                self.wrap(&call.callee, &format!(".builtin({key}, "));
            } else {
                self.wrap(&call.callee, ".callable(");
            }
            self.visit_arguments(&call.arguments);
        } else {
            walk::walk_call_expression(self, call);
        }
    }
}

// Several std functions share an identical CPU signature but different GPU
// results. Pass the original export name to TS, even for an aliased import.
fn builtin_imports(program: &Program) -> HashMap<String, String> {
    let mut names = HashMap::new();
    for statement in &program.body {
        let Statement::ImportDeclaration(import) = statement else {
            continue;
        };
        let Some(specifiers) = &import.specifiers else {
            continue;
        };
        for specifier in specifiers {
            use ImportDeclarationSpecifier::*;
            let export = match (import.source.value.as_str(), specifier) {
                ("typegpu", ImportSpecifier(s)) if s.imported.name() == "std" => "*".to_owned(),
                ("typegpu/std", ImportNamespaceSpecifier(_)) => "*".to_owned(),
                ("typegpu/std", ImportSpecifier(s)) => s.imported.name().to_string(),
                _ => continue,
            };
            names.insert(specifier.name().to_string(), export);
        }
    }
    names
}

fn broad_parameter(ty: &TSType, source: &str) -> bool {
    match ty {
        TSType::TSNumberKeyword(_) => true,
        TSType::TSTypeReference(_) => {
            ty.span().source_text(source).rsplit('.').next() == Some("vecBase")
        }
        TSType::TSUnionType(union) => union.types.iter().all(|member| {
            let name = member
                .span()
                .source_text(source)
                .rsplit('.')
                .next()
                .unwrap();
            matches!(name, "f32" | "f16" | "i32" | "u32")
                || matches!(
                    name.as_bytes(),
                    [b'v', b'2'..=b'4', b'f' | b'h' | b'u' | b'i']
                )
        }),
        _ => false,
    }
}

fn is_gpu(body: &FunctionBody) -> bool {
    body.directives.iter().any(|d| d.directive == "use gpu")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(source: &str) -> String {
        let result = transform(source);
        let mut ranges = Vec::new();
        let mut last_dst = 0;
        for [dst, size, src, len, kind] in result.mappings {
            assert!(dst >= last_dst);
            ranges.push((src, src + len));
            let original = &source[src..src + len];
            let mapped = &result.text[dst..dst + size];
            match kind {
                0 => assert_eq!(original, mapped),
                1 => assert!(matches!(mapped, "abstractFloat" | "abstractInt")),
                _ => panic!("unexpected mapping kind {kind}"),
            }
            last_dst = dst + size;
        }
        ranges.sort_unstable();
        assert!(ranges.windows(2).all(|pair| pair[0].1 <= pair[1].0));
        result.text
    }

    #[test]
    fn specializes_broad_shader_parameters_and_maps_moved_spans() {
        let out = check(
            "const f = (a: number, x: d.f32, b: d.v2f | d.v3h) => { 'use gpu'\n return b * a; };",
        );
        assert!(out.contains("<__tgpuT0 extends number,__tgpuT2 extends d.v2f | d.v3h,>"));
        assert!(out.contains("(__tgpuArg0: __tgpuT0, x: d.f32, __tgpuArg2: __tgpuT2)"));
        assert!(out.contains("'use gpu'; let a = __tgpu.materialize(__tgpuArg0); let b = __tgpu.materialize(__tgpuArg2);"));
        assert!(out.contains("return  __tgpu.materialize(__tgpu.binary(b, '*', a))"));
        for source in [
            "function f(x: number) { return x; }",
            "function f(x: number = 1) { 'use gpu'; return x; }",
            "function f(x: number): number { 'use gpu'; return x; }",
            "function f<T>(x: number) { 'use gpu'; return x; }",
        ] {
            assert!(!check(source).contains("__tgpuArg"));
        }
    }

    #[test]
    fn stores_and_conditionals_keep_comments_and_original_targets() {
        let out = check("function f() { 'use gpu'; a = flag /* ? */ ? x /* : */ : y; a /= 2; }");
        assert!(out.contains(".store(__tgpu.choose(flag /* ? */ , x /* : */ , y))"));
        assert!(out.contains("a = __tgpu.compound(a, '/',  __tgpu.literal.abstractInt)"));
    }

    #[test]
    fn only_directives_enable_gpu_mode_and_nested_functions_reset_it() {
        let source = r#"const __tgpu = "use gpu";
function normal() { log(); 'use gpu'; return 1 + 1; }
const f = () => {
    'use strict'; "use gpu";
    const cpu = () => 1 + 2;
    function inner() { return 2 * 3; }
    return -1.2;
};
const after = 1 + 2;"#;
        let out = check(source);
        assert!(out.contains("log(); 'use gpu'; return 1 + 1"));
        assert!(out.contains("() => 1 + 2"));
        assert!(out.contains("inner() { return 2 * 3; }"));
        assert!(out.contains("__tgpu_.unary('-', __tgpu_.literal.abstractFloat)"));
        assert!(out.contains("const after = 1 + 2;"));
    }

    #[test]
    fn retains_comments_precedence_and_multibyte_identifiers() {
        let out = check("function f() { 'use gpu'; const ł = a /* + */ + b * c; return ł; }");
        assert!(
            out.replace("  ", " ")
                .contains("materialize(__tgpu.binary(a, /* + */ '+', __tgpu.binary(b, '*', c)))"),
            "{out}"
        );
    }

    #[test]
    fn classifies_values_and_preserves_non_expression_literals() {
        let out = check(
            "function f() { 'use gpu'; type T = 1; const o = { 2: [1.0, 0x20, 1_000, 1e2, 1e-2, 1e25] }; return o[2]; }",
        );
        assert_eq!(out.matches(".literal.abstractInt").count(), 4);
        assert_eq!(out.matches(".literal.abstractFloat").count(), 2);
        assert!(out.contains("type T = 1;"));
        assert!(out.contains("{ 2: ["));
        assert!(out.contains("(o)[2]"));
    }

    #[test]
    fn leaves_cpu_and_unparseable_input_alone() {
        for source in ["const a = 1 + 2;", "function f() { 'use gpu'; x *"] {
            assert_eq!(check(source), source);
        }
    }
}
