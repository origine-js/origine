//! Expansion of `#[runtime::promise]`: an async native is written as a fn returning an `Op` (or a `Result` of
//! one) and this attribute, placed above `#[native]` or on a `#[class]` member, turns it into the sync native
//! that makes the promise.
//!
//! The user's fn is renamed `<name>__future`. The emitted fn has the same name, with the host-state parameter
//! replaced by a scope, and returns the promise; its body is the old `native::promise` call.

use proc_macro2::{Span, TokenStream};
use quote::{format_ident, quote};
use syn::spanned::Spanned;
use syn::{FnArg, Generics, Ident, ImplItemFn, ItemFn, Pat, Result, ReturnType, Signature, Type, Visibility};

use crate::native::{Param, classify};

/// The suffix of the renamed fn; `#[class]` skips members that end with it.
pub(crate) const SUFFIX: &str = "__future";

/// What both forms (free fn, member) share: the emitted signature and the inner call.
struct Parts {
    /// The signature of the emitted fn.
    sig: Signature,
    /// The statements building the inner call's value, run inside the closure.
    call: TokenStream,
}

fn expand_signature(original: &Signature, receiver: bool) -> Result<(Signature, Parts)> {
    if original.asyncness.is_some() {
        return Err(syn::Error::new(original.span(), "#[runtime::promise] takes a fn that returns an `Op` (or a `Result` of one), not an `async fn`"));
    }
    if matches!(original.output, ReturnType::Default) {
        return Err(syn::Error::new(original.span(), "#[runtime::promise] needs a fn that returns an `Op` (or a `Result` of one)"));
    }
    let inner_name = format_ident!("{}{}", original.ident, SUFFIX);
    let mut inner = original.clone();
    inner.ident = inner_name.clone();

    let mut sig = original.clone();
    sig.output = ReturnType::Default; // set below
    let mut inputs = syn::punctuated::Punctuated::<FnArg, syn::Token![,]>::new();
    let mut forwarded = Vec::new();
    let mut scope_name: Option<Ident> = None;
    let mut scope_at: Option<usize> = None;
    let mut host_at = None;
    let mut host_mut = false;
    let mut have_receiver = None;
    for (position, input) in original.inputs.iter().enumerate() {
        match input {
            FnArg::Receiver(found) => {
                inputs.push(FnArg::Receiver(found.clone()));
                have_receiver = Some(());
            }
            FnArg::Typed(typed) => match classify(&typed.ty) {
                Param::Host { mutable } => {
                    host_at = Some(forwarded.len());
                    host_mut = mutable;
                    forwarded.push(quote!(__host));
                }
                Param::Scope => {
                    let Pat::Ident(name) = &*typed.pat else {
                        return Err(syn::Error::new(typed.pat.span(), "the scope parameter of a promise native must be a plain name"));
                    };
                    scope_name = Some(name.ident.clone());
                    scope_at = Some(inputs.len());
                    inputs.push(input.clone());
                    forwarded.push(quote!(#name));
                }
                Param::Key => {
                    let name = format_ident!("__key{}", position);
                    let ty = &typed.ty;
                    inputs.push(syn::parse_quote!(#name: #ty));
                    forwarded.push(quote!(#name));
                }
                Param::Arg(_) => {
                    let name = format_ident!("__arg{}", position);
                    let ty = &typed.ty;
                    inputs.push(syn::parse_quote!(#name: #ty));
                    forwarded.push(quote!(#name));
                }
            },
        }
    }
    let _ = have_receiver;
    if receiver && !original.inputs.iter().any(|input| matches!(input, FnArg::Receiver(_))) {
        return Err(syn::Error::new(original.span(), "a promise member takes `&self`"));
    }
    // A scope is needed to make the promise; without one of its own the fn gets `__scope`.
    let lifetime = original
        .generics
        .lifetimes()
        .find(|param| param.lifetime.ident == "s")
        .map(|param| param.lifetime.clone());
    let mut generics: Generics = original.generics.clone();
    // A scope written with elided lifetimes gets a named one, which the returned promise carries.
    let lifetime = match (lifetime, scope_at) {
        (None, Some(at)) => {
            let lt: syn::Lifetime = syn::parse_quote!('__s);
            generics.params.insert(0, syn::parse_quote!(#lt));
            let mut rebuilt = Vec::new();
            for (index, input) in inputs.iter().enumerate() {
                if index == at && let FnArg::Typed(typed) = input {
                    let mut typed = typed.clone();
                    typed.ty = Box::new(syn::parse_quote!(&mut ::origine_ext::v8::PinScope<#lt, '_>));
                    rebuilt.push(FnArg::Typed(typed));
                } else {
                    rebuilt.push(input.clone());
                }
            }
            inputs = rebuilt.into_iter().collect();
            Some(lt)
        }
        (found, _) => found,
    };
    let scope_ident = match &scope_name {
        Some(name) => name.clone(),
        None => {
            let scope = Ident::new("__scope", Span::call_site());
            let lt = match lifetime {
                Some(lt) => lt,
                None => {
                    let lt: syn::Lifetime = syn::parse_quote!('__s);
                    generics.params.insert(0, syn::parse_quote!(#lt));
                    lt
                }
            };
            let at = usize::from(inputs.iter().any(|input| matches!(input, FnArg::Receiver(_))));
            let ty: Type = syn::parse_quote!(&mut ::origine_ext::v8::PinScope<#lt, '_>);
            inputs.insert(at, syn::parse_quote!(#scope: #ty));
            scope
        }
    };
    sig.generics = generics;
    sig.inputs = inputs;
    sig.output = syn::parse_quote!(-> ::core::result::Result<::origine_ext::v8::Local<'_, ::origine_ext::v8::Value>, ::origine_ext::NativeError>);
    // The output lifetime: the scope's first (`'s`, or `'__s`).
    let lt = sig
        .generics
        .lifetimes()
        .find(|param| param.lifetime.ident == "s" || param.lifetime.ident == "__s")
        .map(|param| param.lifetime.clone());
    if let Some(lt) = lt {
        sig.output = syn::parse_quote!(-> ::core::result::Result<::origine_ext::v8::Local<#lt, ::origine_ext::v8::Value>, ::origine_ext::NativeError>);
    }
    let host_fetch = host_at.map(|_| {
        if host_mut {
            quote!(let __host = ::origine_ext::native::host_mut(#scope_ident)?;)
        } else {
            quote!(let __host = ::origine_ext::native::host_ref(#scope_ident)?;)
        }
    });
    let callee = if receiver { quote!(self.#inner_name) } else { quote!(#inner_name) };
    // The closure gets the scope as its own parameter, shadowing the outer one.
    let call = quote! {
        ::origine_api::runtime::promise(#scope_ident, move |#scope_ident| {
            #host_fetch
            ::origine_api::runtime::IntoOp::into_op(#callee(#(#forwarded),*))
        })
    };
    let _ = inner;
    Ok((original.clone(), Parts { sig, call }))
}

/// Adds `rejects_decode` to the `#[native(..)]` below `#[runtime::promise]`: the native returns a promise, so an
/// argument that does not decode rejects it instead of throwing. A fn with no `#[native]` is an error.
fn mark_native(attrs: &mut [syn::Attribute]) -> Result<()> {
    for attr in attrs.iter_mut() {
        if attr.path().segments.last().is_some_and(|segment| segment.ident == "native")
            && let syn::Meta::List(list) = &mut attr.meta
        {
            let tokens = list.tokens.clone();
            let marker = Ident::new(crate::native::REJECTS_DECODE, Span::call_site());
            list.tokens = if tokens.is_empty() { quote!(#marker) } else { quote!(#tokens, #marker) };
            return Ok(());
        }
    }
    Err(syn::Error::new(Span::call_site(), "`#[runtime::promise]` goes above `#[native(..)]` on a free fn"))
}

/// `#[runtime::promise]` on a free fn.
pub fn expand_fn(item: TokenStream) -> Result<TokenStream> {
    let func: ItemFn = syn::parse2(item)?;
    let (_, parts) = expand_signature(&func.sig, false)?;
    let inner_name = format_ident!("{}{}", func.sig.ident, SUFFIX);
    let mut inner = func.clone();
    inner.sig.ident = inner_name;
    inner.attrs = vec![syn::parse_quote!(#[allow(clippy::too_many_arguments, non_snake_case)])];
    inner.vis = Visibility::Inherited;
    let mut wrapper = func.clone();
    wrapper.sig = parts.sig;
    let call = parts.call;
    wrapper.block = syn::parse_quote!({ #call });
    mark_native(&mut wrapper.attrs)?;
    Ok(quote!(#inner #wrapper))
}

/// A promise member of a `#[class]` impl block: the renamed inner member and the emitted one.
pub(crate) fn expand_member(func: &ImplItemFn) -> Result<(ImplItemFn, ImplItemFn)> {
    let (_, parts) = expand_signature(&func.sig, true)?;
    let inner_name = format_ident!("{}{}", func.sig.ident, SUFFIX);
    let mut inner = func.clone();
    inner.sig.ident = inner_name;
    inner.attrs = vec![syn::parse_quote!(#[allow(clippy::too_many_arguments, non_snake_case)])];
    inner.vis = Visibility::Inherited;
    let mut wrapper = func.clone();
    wrapper.sig = parts.sig;
    let call = parts.call;
    wrapper.block = syn::parse_quote!({ #call });
    Ok((inner, wrapper))
}
