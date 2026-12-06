//! Expansion of `#[class(...)]` on an impl block: the Rust type becomes a JS class (see `origine_ext_io::class`).

use origine_api_core::arg::camel_case;
use proc_macro2::{Span, TokenStream};
use quote::{format_ident, quote};
use syn::parse::Parser;
use syn::punctuated::Punctuated;
use syn::spanned::Spanned;
use syn::{FnArg, ImplItem, ImplItemFn, ItemImpl, Meta, Result, Token, Type};

use crate::promise;
use crate::native::{call_body, js_length, parameters, path_of, side_effect_of, string_of};

/// `#[class(...)]` arguments.
struct ClassOptions {
    /// `namespace.Name`: the installer is `native.<namespace>.<Name>`, the class is named `Name`.
    path: String,
    /// The default `SideEffect` variant of the members.
    side_effect: &'static str,
}

fn class_options(attr: TokenStream) -> Result<ClassOptions> {
    let metas = Punctuated::<Meta, Token![,]>::parse_terminated.parse2(attr)?;
    let (mut path, mut side_effect) = (None, None);
    for meta in &metas {
        match meta {
            Meta::NameValue(nv) if nv.path.is_ident("path") => path = Some(path_of(nv, "tls.RootPki")?),
            Meta::NameValue(nv) if nv.path.is_ident("side_effect") => side_effect = Some(side_effect_of(nv)?),
            other => return Err(syn::Error::new(other.span(), "expected `path = \"...\"` or `side_effect = \"...\"`")),
        }
    }
    let path = path.ok_or_else(|| {
        syn::Error::new(
            Span::call_site(),
            "#[class] needs a path: #[class(path = \"namespace.ClassName\", ..)], where the glue installs it",
        )
    })?;
    let side_effect = side_effect.ok_or_else(|| {
        syn::Error::new(
            Span::call_site(),
            "#[class] needs an explicit side_effect, the default of its members: #[class(side_effect = \"none\" | \"receiver\" | \"any\")]",
        )
    })?;
    Ok(ClassOptions { path, side_effect })
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Static,
    Method,
    Getter,
    Setter,
}

/// One member: its kind and options, parsed from (and stripped of) its attribute.
struct MemberOptions {
    kind: Kind,
    name: Option<String>,
    side_effect: Option<&'static str>,
}

const MEMBER_ATTRS: [&str; 4] = ["static_method", "method", "getter", "setter"];

fn member_options(func: &mut ImplItemFn) -> Result<Option<MemberOptions>> {
    let mut found = None;
    let mut kept = Vec::new();
    for attr in func.attrs.drain(..) {
        let Some(kind) = MEMBER_ATTRS.iter().position(|name| attr.path().is_ident(name)) else {
            kept.push(attr);
            continue;
        };
        if found.is_some() {
            return Err(syn::Error::new(attr.span(), "a member takes one of #[static_method], #[method], #[getter] or #[setter]"));
        }
        let kind = [Kind::Static, Kind::Method, Kind::Getter, Kind::Setter][kind];
        let mut options = MemberOptions { kind, name: None, side_effect: None };
        if let Meta::List(_) = &attr.meta {
            let metas = attr.parse_args_with(Punctuated::<Meta, Token![,]>::parse_terminated)?;
            for meta in &metas {
                match meta {
                    Meta::NameValue(nv) if nv.path.is_ident("name") => {
                        let text = string_of(nv, "name must be a string: the JS name of the member")?;
                        options.name = Some(text.value());
                    }
                    Meta::NameValue(nv) if nv.path.is_ident("side_effect") => options.side_effect = Some(side_effect_of(nv)?),
                    other => {
                        return Err(syn::Error::new(other.span(), "expected `name = \"...\"` or `side_effect = \"...\"`"));
                    }
                }
            }
        }
        found = Some(options);
    }
    func.attrs = kept;
    Ok(found)
}

/// Removes a `#[runtime::promise]` attribute from `attrs`; true when there was one.
fn take_promise_attr(attrs: &mut Vec<syn::Attribute>) -> bool {
    let before = attrs.len();
    attrs.retain(|attr| {
        let segments: Vec<_> = attr.path().segments.iter().map(|segment| segment.ident.to_string()).collect();
        !(segments.last().is_some_and(|last| last == "promise") && segments.len() <= 2)
    });
    attrs.len() != before
}

/// `RootPki` -> `ROOT_PKI` (the registry constant `CLASS_ROOT_PKI`).
pub(crate) fn upper_snake(name: &str) -> String {
    let mut out = String::with_capacity(name.len() + 4);
    let mut previous_lower = false;
    for ch in name.chars() {
        if ch.is_ascii_uppercase() && previous_lower {
            out.push('_');
        }
        previous_lower = ch.is_ascii_lowercase() || ch.is_ascii_digit();
        out.extend(ch.to_uppercase());
    }
    out
}

/// `an Identity`, `a RootPki`.
fn expected(name: &str) -> String {
    let article = if name.starts_with(['A', 'E', 'I', 'O', 'U']) { "an" } else { "a" };
    format!("{article} {name}")
}

pub fn expand(attr: TokenStream, item: TokenStream) -> Result<TokenStream> {
    let options = class_options(attr)?;
    let mut block: ItemImpl = syn::parse2(item)?;
    if block.trait_.is_some() {
        return Err(syn::Error::new(block.span(), "#[class] goes on an inherent impl block (`impl RootPki { .. }`), not a trait impl"));
    }
    if !block.generics.params.is_empty() || block.generics.where_clause.is_some() {
        return Err(syn::Error::new(block.generics.span(), "a #[class] type cannot be generic"));
    }
    let Type::Path(self_path) = &*block.self_ty else {
        return Err(syn::Error::new(block.self_ty.span(), "#[class] needs a named type: `impl RootPki { .. }`"));
    };
    let type_ident = self_path.path.segments.last().map(|segment| segment.ident.clone()).expect("a path has a segment");
    let class_name = options.path.split_once('.').map(|(_, name)| name.to_owned()).expect("checked by path_of");
    if !class_name.starts_with(|c: char| c.is_ascii_uppercase()) {
        return Err(syn::Error::new(Span::call_site(), "a class name starts with a capital letter: path = \"namespace.ClassName\""));
    }

    // `#[runtime::promise]` members become the renamed inner fn and the emitted one before anything else reads them.
    let mut items = Vec::with_capacity(block.items.len());
    let mut promises = std::collections::HashSet::new();
    for item in std::mem::take(&mut block.items) {
        match item {
            ImplItem::Fn(mut func) => {
                if take_promise_attr(&mut func.attrs) {
                    let (inner, wrapper) = promise::expand_member(&func)?;
                    promises.insert(func.sig.ident.to_string());
                    items.push(ImplItem::Fn(inner));
                    items.push(ImplItem::Fn(wrapper));
                } else {
                    items.push(ImplItem::Fn(func));
                }
            }
            other => items.push(other),
        }
    }
    block.items = items;

    let mut raws = Vec::new();
    let mut members = Vec::new();
    for item in &mut block.items {
        let ImplItem::Fn(func) = item else { continue };
        if func.sig.ident.to_string().ends_with(promise::SUFFIX) {
            continue;
        }
        let found = member_options(func)?;
        let sig = &func.sig;
        let receiver = sig.inputs.iter().find_map(|input| match input {
            FnArg::Receiver(receiver) => Some(receiver),
            FnArg::Typed(_) => None,
        });
        let member = match (found, receiver) {
            (Some(member), _) => member,
            (None, Some(_)) => MemberOptions { kind: Kind::Method, name: None, side_effect: None },
            (None, None) => {
                return Err(syn::Error::new(
                    sig.ident.span(),
                    "a #[class] fn without `&self` must be marked #[static_method]; put helpers in another impl block",
                ));
            }
        };
        match (member.kind, receiver) {
            (Kind::Static, Some(receiver)) => {
                return Err(syn::Error::new(receiver.span(), "a #[static_method] takes no `self`"));
            }
            (Kind::Method | Kind::Getter | Kind::Setter, None) => {
                return Err(syn::Error::new(sig.span(), "a method, getter or setter takes `&self`"));
            }
            (Kind::Method | Kind::Getter | Kind::Setter, Some(receiver))
                if receiver.reference.is_none() || receiver.mutability.is_some() =>
            {
                return Err(syn::Error::new(
                    receiver.span(),
                    "a member takes `&self`: the value is shared with the garbage collector, so mutation goes through a Cell/RefCell",
                ));
            }
            _ => {}
        }
        let generic = sig.generics.params.iter().any(|param| !matches!(param, syn::GenericParam::Lifetime(_)));
        if generic || sig.generics.where_clause.is_some() {
            return Err(syn::Error::new(sig.generics.span(), "a #[class] member cannot be generic (lifetime parameters are fine)"));
        }
        if sig.constness.is_some() || sig.unsafety.is_some() || sig.abi.is_some() || sig.variadic.is_some() {
            return Err(syn::Error::new(sig.span(), "a #[class] member must be a plain fn"));
        }
        if sig.asyncness.is_some() {
            return Err(syn::Error::new(sig.span(), "an async member needs `#[runtime::promise]` above its `#[method]`"));
        }
        let what = format!("member `{}`", sig.ident);
        let params = parameters(&sig.inputs, &what, false)?;
        if member.kind == Kind::Getter && js_length(&params) != 0 {
            return Err(syn::Error::new(sig.inputs.span(), "a getter takes no JS arguments"));
        }
        if member.kind == Kind::Setter && js_length(&params) != 1 {
            return Err(syn::Error::new(sig.inputs.span(), "a setter takes exactly one JS argument"));
        }

        let rust_name = &sig.ident;
        let js_name = member.name.unwrap_or_else(|| camel_case(&rust_name.to_string()));
        let raw = format_ident!("__origine_member_{}", rust_name);
        let receiver = (member.kind != Kind::Static).then(|| {
            quote! { let __this: &Self = ::origine_ext::class::receiver::<Self>(scope, args, #js_name)?; }
        });
        let body = call_body(quote!(Self::#rust_name), &params, promises.contains(&rust_name.to_string()), receiver);
        raws.push(quote! {
            #[doc(hidden)]
            #[doc = "The V8 callback of the member of the same name."]
            #[doc = ""]
            #[doc = "# Safety"]
            #[doc = ""]
            #[doc = "Only V8 may call this, as a function callback; `info` must be the pointer V8 passed."]
            unsafe extern "C" fn #raw(info: *const ::origine_ext::v8::FunctionCallbackInfo) {
                // SAFETY: forwarded from this function's contract: `info` is the callback info V8 passed.
                unsafe {
                    ::origine_ext::native::run_sync(info, |scope, args| {
                        #body
                    })
                }
            }
        });
        let kind = format_ident!(
            "{}",
            match member.kind {
                Kind::Static => "Static",
                Kind::Method => "Method",
                Kind::Getter => "Getter",
                Kind::Setter => "Setter",
            }
        );
        let side_effect =
            format_ident!("{}", member.side_effect.unwrap_or(if member.kind == Kind::Getter { "None" } else { options.side_effect }));
        let length = i32::try_from(js_length(&params)).expect("few arguments");
        members.push(quote! {
            ::origine_ext::class::Member {
                name: #js_name,
                kind: ::origine_ext::class::MemberKind::#kind,
                callback: Self::#raw,
                side_effect: ::origine_ext::native::SideEffect::#side_effect,
                length: #length,
            }
        });
    }

    let self_ty = &block.self_ty;
    let expected = expected(&class_name);
    let table = format_ident!("CLASS_{}", upper_snake(&type_ident.to_string()));
    let path = &options.path;
    Ok(quote! {
        #block

        impl #self_ty {
            #(#raws)*
        }

        impl ::origine_ext::class::Class for #self_ty {
            const NAME: &'static str = #class_name;
            const EXPECTED: &'static str = #expected;
            const MEMBERS: &'static [::origine_ext::class::Member] = &[#(#members),*];
        }

        /// An instance of the class: wrapped in a new object of the current realm.
        impl<'s> ::origine_ext::IntoJs<'s> for #self_ty {
            fn into_js(
                self,
                scope: &mut ::origine_ext::v8::PinScope<'s, '_>,
            ) -> ::core::result::Result<::origine_ext::v8::Local<'s, ::origine_ext::v8::Value>, ::origine_ext::NativeError> {
                ::origine_ext::class::wrap(scope, self)
            }
        }

        #[doc = "The installer of the class, for registration (`native.<namespace>.<Class>(failure, members?)`)."]
        pub(crate) const #table: ::origine_ext::native::RawNative = ::origine_ext::native::RawNative {
            callback: ::origine_ext::class::install::<#self_ty>,
            side_effect: ::origine_ext::native::SideEffect::Any,
            path: #path,
        };
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use quote::quote;

    fn text(attr: TokenStream, item: TokenStream) -> String {
        expand(attr, item).expect("expands").to_string()
    }

    fn error(attr: TokenStream, item: TokenStream) -> String {
        expand(attr, item).expect_err("rejected").to_string()
    }

    #[test]
    fn a_class_gets_members_an_installer_and_conversions() {
        let out = text(
            quote!(path = "tls.RootPki", side_effect = "any"),
            quote! {
                impl RootPki {
                    /// Docs stay.
                    #[static_method(name = "fromPem")]
                    fn from_pem(pem: ArrayBufferArg<'_>) -> Result<RootPki, NativeError> { todo!() }
                    #[static_method]
                    fn bundled() -> RootPki { todo!() }
                    fn release(&self) {}
                    #[getter]
                    fn closed(&self, host: &HostState) -> bool { true }
                }
            },
        );
        assert!(out.contains("const NAME : & 'static str = \"RootPki\""), "{out}");
        assert!(out.contains("const EXPECTED : & 'static str = \"a RootPki\""), "{out}");
        assert!(out.contains("name : \"fromPem\""), "{out}");
        assert!(out.contains("name : \"bundled\""), "{out}");
        assert!(out.contains("MemberKind :: Getter"), "{out}");
        assert!(out.contains("CLASS_ROOT_PKI"), "{out}");
        assert!(out.contains("class :: install :: < RootPki >"), "{out}");
        assert!(out.contains("path : \"tls.RootPki\""), "{out}");
        assert!(out.contains("receiver :: < Self > (scope , args , \"release\")"), "{out}");
        assert!(out.contains("Self :: release (__this)"), "{out}");
        assert!(out.contains("Self :: closed (__this , __host)"), "{out}");
        assert!(!out.contains("# [static_method"), "{out}");
        // A getter defaults to no side effect, a method to the class's.
        let getter = out.find("name : \"closed\"").unwrap();
        assert!(out[getter..].contains("SideEffect :: None"), "{out}");
        assert!(out.contains("length : 1i32"), "{out}");
    }

    #[test]
    fn setters_pair_with_getters_by_name() {
        let out = text(
            quote!(path = "net.SendQueue", side_effect = "any"),
            quote! {
                impl SendQueue {
                    #[getter]
                    fn limit(&self) -> u32 { 1 }
                    #[setter(name = "limit")]
                    fn set_limit(&self, value: u32) {}
                }
            },
        );
        assert!(out.contains("MemberKind :: Setter"), "{out}");
        assert_eq!(out.matches("name : \"limit\"").count(), 2, "{out}");
    }

    #[test]
    fn promise_members_and_names() {
        let out = text(
            quote!(path = "dns.Resolver", side_effect = "any"),
            quote! {
                impl ResolverHandle {
                    #[runtime::promise]
                    #[method(side_effect = "receiver")]
                    fn lookup_all(&self, host: &mut HostState, name: String) -> Result<Op<'static, F>, NativeError> { todo!() }
                }
            },
        );
        assert!(out.contains("name : \"lookupAll\""), "{out}");
        assert!(out.contains("origine_ext_runtime :: promise"), "{out}");
        assert!(out.contains("self . lookup_all__future (__host , __arg2)"), "{out}");
        assert!(!out.contains("lookup_all__future\" ,"), "{out}");
        assert!(out.contains("SideEffect :: Receiver"), "{out}");
        assert!(out.contains("CLASS_RESOLVER_HANDLE"), "{out}");
        assert!(out.contains("\"Resolver\""), "{out}");
        assert!(out.contains("\"an Identity\"") || expected("Identity") == "an Identity");
    }

    #[test]
    fn class_errors_are_reported() {
        let item = || quote! { impl T {} };
        assert!(error(quote!(side_effect = "any"), item()).contains("needs a path"));
        assert!(error(quote!(path = "t.T"), item()).contains("explicit side_effect"));
        assert!(error(quote!(path = "t.lower", side_effect = "any"), item()).contains("capital"));
        assert!(error(quote!(path = "t.T", side_effect = "any", bogus), item()).contains("expected"));
        let attr = || quote!(path = "t.T", side_effect = "any");
        assert!(error(attr(), quote! { impl Tr for T {} }).contains("inherent"));
        assert!(error(attr(), quote! { impl<X> T<X> {} }).contains("generic"));
        assert!(error(attr(), quote! { impl T { fn helper() {} } }).contains("#[static_method]"));
        assert!(error(attr(), quote! { impl T { #[static_method] fn f(&self) {} } }).contains("no `self`"));
        assert!(error(attr(), quote! { impl T { fn f(&mut self) {} } }).contains("Cell"));
        assert!(error(attr(), quote! { impl T { fn f(self) {} } }).contains("Cell"));
        assert!(error(attr(), quote! { impl T { #[getter] fn g(&self, x: u32) -> u32 { x } } }).contains("no JS arguments"));
        assert!(error(attr(), quote! { impl T { #[getter(promise)] fn g(&self) -> u32 { 1 } } }).contains("expected"));
        assert!(error(attr(), quote! { impl T { fn f(&self, key: ScopeKey) {} } }).contains("ScopeKey"));
        assert!(error(attr(), quote! { impl T { async fn f(&self) {} } }).contains("promise"));
        assert!(error(attr(), quote! { impl T { #[method] #[getter] fn f(&self) {} } }).contains("one of"));
        assert!(error(attr(), quote! { impl T { #[setter] fn s(&self) {} } }).contains("exactly one"));
        assert!(error(attr(), quote! { impl T { #[setter(promise)] fn s(&self, x: u32) {} } }).contains("expected"));
    }

    #[test]
    fn constant_names() {
        assert_eq!(upper_snake("RootPki"), "ROOT_PKI");
        assert_eq!(upper_snake("TlsSessions"), "TLS_SESSIONS");
        assert_eq!(upper_snake("Resolver"), "RESOLVER");
        assert_eq!(upper_snake("ResolverHandle"), "RESOLVER_HANDLE");
        assert_eq!(expected("Identity"), "an Identity");
    }
}
