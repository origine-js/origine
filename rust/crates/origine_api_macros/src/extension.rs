//! Expansion of `extension! { name: .., natives: [..], hooks: {..}, guest: .. }`.

use proc_macro2::{Span, TokenStream};
use quote::quote;
use syn::parse::{Parse, ParseStream};
use syn::punctuated::Punctuated;
use syn::{Attribute, Ident, LitStr, Path, Result, Token, braced, bracketed};

use crate::class::upper_snake;

/// One entry of `natives`: a path to a `#[native]` fn or a `#[class]` type, with its attributes.
struct Entry {
    attrs: Vec<Attribute>,
    path: Path,
}

impl Parse for Entry {
    fn parse(input: ParseStream<'_>) -> Result<Self> {
        Ok(Entry { attrs: input.call(Attribute::parse_outer)?, path: input.parse()? })
    }
}

struct Hook {
    key: Ident,
    value: Path,
}

impl Parse for Hook {
    fn parse(input: ParseStream<'_>) -> Result<Self> {
        let key = input.parse()?;
        input.parse::<Token![:]>()?;
        Ok(Hook { key, value: input.parse()? })
    }
}

struct Definition {
    name: LitStr,
    natives: Vec<Entry>,
    hooks: Vec<Hook>,
    guest: Option<Path>,
}

fn key(input: ParseStream<'_>, name: &str) -> Result<()> {
    let found: Ident = input.parse()?;
    if found != name {
        return Err(syn::Error::new(found.span(), format!("expected `{name}:`")));
    }
    input.parse::<Token![:]>()?;
    Ok(())
}

impl Parse for Definition {
    fn parse(input: ParseStream<'_>) -> Result<Self> {
        key(input, "name")?;
        let name = input.parse()?;
        input.parse::<Token![,]>()?;
        key(input, "natives")?;
        let content;
        bracketed!(content in input);
        let natives = Punctuated::<Entry, Token![,]>::parse_terminated(&content)?.into_iter().collect();
        input.parse::<Token![,]>()?;
        key(input, "hooks")?;
        let content;
        braced!(content in input);
        let hooks = Punctuated::<Hook, Token![,]>::parse_terminated(&content)?.into_iter().collect();
        let mut guest = None;
        if input.parse::<Option<Token![,]>>()?.is_some() && !input.is_empty() {
            key(input, "guest")?;
            guest = Some(input.parse()?);
            input.parse::<Option<Token![,]>>()?;
        }
        Ok(Definition { name, natives, hooks, guest })
    }
}

/// The registry constant of a listed path: `NATIVE_<FN>` for a fn, `CLASS_<TYPE>` for a type.
fn constant(mut path: Path) -> Result<Path> {
    let segment = path.segments.last_mut().ok_or_else(|| syn::Error::new(Span::call_site(), "an empty path"))?;
    let name = segment.ident.to_string();
    let constant = if name.starts_with(|c: char| c.is_ascii_uppercase()) {
        format!("CLASS_{}", upper_snake(&name))
    } else {
        format!("NATIVE_{}", name.to_uppercase())
    };
    segment.ident = Ident::new(&constant, segment.ident.span());
    Ok(path)
}

pub fn expand(item: TokenStream) -> Result<TokenStream> {
    let Definition { name, natives, hooks, guest } = syn::parse2(item)?;
    let natives = natives
        .into_iter()
        .map(|Entry { attrs, path }| {
            let path = constant(path)?;
            Ok(quote!(#(#attrs)* #path))
        })
        .collect::<Result<Vec<_>>>()?;
    let hooks = hooks.iter().map(|Hook { key, value }| quote!(#key: ::core::option::Option::Some(#value)));
    let guest = match guest {
        Some(path) => quote!(::core::option::Option::Some(&#path)),
        None => quote!(::core::option::Option::None),
    };
    Ok(quote! {
        #[doc = "Where this extension's state lives in a `HostState`."]
        pub static SLOT: ::origine_api::ext::Slot = ::origine_api::ext::Slot::new();

        #[doc = "The extension, as the registry lists it."]
        #[allow(clippy::needless_update)]
        pub static EXTENSION: ::origine_api::ext::Extension = ::origine_api::ext::Extension {
            name: #name,
            natives: &[#(#natives),*],
            hooks: ::origine_api::ext::Hooks { #(#hooks,)* ..::origine_api::ext::Hooks::NONE },
            slot: &SLOT,
            guest: #guest,
        };
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(item: TokenStream) -> String {
        expand(item).expect("expands").to_string()
    }

    #[test]
    fn natives_and_classes_are_mangled_and_attributes_kept() {
        let out = text(quote!(name: "io", natives: [io_create, crate::stream::TcpStreamUnshaped, #[cfg(feature = "tls")] RootPki], hooks: {}));
        assert!(out.contains("NATIVE_IO_CREATE"), "{out}");
        assert!(out.contains("crate :: stream :: CLASS_TCP_STREAM_UNSHAPED"), "{out}");
        assert!(out.contains("# [cfg (feature = \"tls\")] CLASS_ROOT_PKI"), "{out}");
        assert!(out.contains("guest : :: core :: option :: Option :: None"), "{out}");
    }

    #[test]
    fn hooks_and_a_guest_are_wrapped() {
        let out = text(quote!(name: "fs", natives: [], hooks: { configure: configure, }, guest: GUEST,));
        assert!(out.contains("configure : :: core :: option :: Option :: Some (configure)"), "{out}");
        assert!(out.contains("Option :: Some (& GUEST)"), "{out}");
    }

    #[test]
    fn wrong_keys_are_reported() {
        assert!(expand(quote!(natives: [])).expect_err("rejected").to_string().contains("expected `name:`"));
    }
}
