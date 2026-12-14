//! Facts about scalar expressions in a specialized shader. TypeScript defers
//! conditional types on generic parameters, so it cannot see that materializing
//! a local a second time is redundant, or that e.g. x * 2 keeps x's type.
use oxc_ast::ast::*;
use oxc_span::{GetSpan, Span};
use std::collections::HashMap;

#[derive(Default)]
pub struct Scalars {
    expressions: HashMap<Span, ResultType>,
}

enum ResultType {
    // At least one concrete operand, but the result needs normal unification.
    Inferred,
    // The operator preserves a known operand's type.
    Preserved,
}

enum Operand {
    AbstractInt,
    AbstractFloat,
    // The span identifies the source of a scalar's type, not its value.
    Concrete(Span),
}

pub fn abstract_int(n: &NumericLiteral) -> bool {
    n.value.fract() == 0.0 && n.value < 2f64.powi(63)
}

impl Scalars {
    pub fn is_concrete(&self, expr: &Expression) -> bool {
        self.expressions
            .contains_key(&expr.without_parentheses().span())
    }

    pub fn preserves_type(&self, span: Span) -> bool {
        matches!(self.expressions.get(&span), Some(ResultType::Preserved))
    }

    // Only inspect straight-line declarations and returns in the function's
    // own scope. Nested scopes and unknown expressions keep the normal checks.
    pub fn analyze<'a>(&mut self, params: &FormalParameters<'a>, body: &FunctionBody<'a>) {
        let mut origins = HashMap::new();
        for p in &params.items {
            if let Some(annotation) = &p.type_annotation
                && matches!(annotation.type_annotation, TSType::TSNumberKeyword(_))
                && let BindingPattern::BindingIdentifier(id) = &p.pattern
            {
                origins.insert(id.name.as_str(), id.span);
            }
        }
        if origins.is_empty() {
            return;
        }
        for stmt in &body.statements {
            match stmt {
                Statement::VariableDeclaration(decl) => {
                    for binding in &decl.declarations {
                        if binding.type_annotation.is_none()
                            && let Some(init) = &binding.init
                            && let Some(Operand::Concrete(origin)) = self.scalar(init, &origins)
                            && let BindingPattern::BindingIdentifier(id) = &binding.id
                        {
                            origins.insert(id.name.as_str(), origin);
                        }
                    }
                }
                Statement::ReturnStatement(ret) => {
                    if let Some(value) = &ret.argument {
                        self.scalar(value, &origins);
                    }
                }
                _ => {}
            }
        }
    }

    fn scalar(&mut self, expr: &Expression, origins: &HashMap<&str, Span>) -> Option<Operand> {
        use Operand::*;
        use ResultType::*;
        let expr = expr.without_parentheses();
        let (origin, result) = match expr {
            Expression::NumericLiteral(n) => {
                return Some(if abstract_int(n) {
                    AbstractInt
                } else {
                    AbstractFloat
                });
            }
            Expression::Identifier(id) => (*origins.get(id.name.as_str())?, Inferred),
            Expression::BinaryExpression(b) if b.operator.is_arithmetic() => {
                let left = self.scalar(&b.left, origins)?;
                let right = self.scalar(&b.right, origins)?;
                let preserves = matches!(b.operator.as_str(), "+" | "-" | "*" | "%");
                match (left, right) {
                    (Concrete(a), Concrete(b)) if preserves && a == b => (a, Preserved),
                    (Concrete(a), AbstractInt) | (AbstractInt, Concrete(a)) if preserves => {
                        (a, Preserved)
                    }
                    // Distinct parameters may specialize differently, and
                    // division and exponentiation may promote to a float.
                    (Concrete(_), _) | (_, Concrete(_)) => (b.span, Inferred),
                    _ => return None,
                }
            }
            _ => return None,
        };
        self.expressions.insert(expr.span(), result);
        Some(Concrete(origin))
    }
}
