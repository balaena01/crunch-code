use std::fs::{self, File};
use std::os::windows::fs::MetadataExt;
use std::os::windows::io::FromRawHandle;
use std::path::{Path, PathBuf};
use std::ptr;

use windows_sys::Wdk::Foundation::OBJECT_ATTRIBUTES;
use windows_sys::Wdk::Storage::FileSystem::{
    NtOpenFile, FILE_NON_DIRECTORY_FILE, FILE_OPEN_REPARSE_POINT, FILE_SYNCHRONOUS_IO_NONALERT,
};
use windows_sys::Win32::Foundation::{
    OBJ_CASE_INSENSITIVE, OBJ_DONT_REPARSE, STATUS_SUCCESS, UNICODE_STRING,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ,
    FILE_SHARE_WRITE, SYNCHRONIZE,
};
use windows_sys::Win32::System::IO::IO_STATUS_BLOCK;

use super::{strip_verbatim_prefix, AccessPolicy, MAX_SINGLE_FILE_BYTES};

// One resolved parent per search, never an authorization for its children.
#[derive(Default)]
pub(super) struct Siblings {
    parent: PathBuf,
    nt_path: Vec<u16>,
}

impl Siblings {
    pub(super) fn metadata(&mut self, path: &Path, policy: &AccessPolicy) -> Option<fs::Metadata> {
        let raw = path.to_str()?;
        let parent = path.parent()?;
        // Accept only ordinary drive paths. Fall back on short names, streams,
        // dot segments and spellings that Win32 may normalize differently.
        if !raw.as_bytes().first()?.is_ascii_alphabetic()
            || !raw.get(1..)?.starts_with(":\\")
            || raw[3..].contains(['/', ':', '~'])
            || raw[3..]
                .split('\\')
                .any(|s| s.is_empty() || s.ends_with(['.', ' ']))
        {
            return None;
        }
        if parent.as_os_str() != self.parent.as_os_str() {
            self.parent.clear();
            let resolved = fs::canonicalize(parent).ok()?;
            resolved.to_str()?;
            let resolved = strip_verbatim_prefix(&resolved);
            if resolved.as_os_str() == parent.as_os_str() {
                self.nt_path.clear();
                self.nt_path.extend(r"\??\".encode_utf16());
                self.nt_path.extend(resolved.to_str()?.encode_utf16());
                if !self.nt_path.ends_with(&[b'\\' as u16]) {
                    self.nt_path.push(b'\\' as u16);
                }
                self.parent = resolved;
            }
            return None;
        }
        if !policy.outside_data_roots(path) {
            return None;
        }
        let start = self.nt_path.len();
        self.nt_path
            .extend(path.file_name()?.to_str()?.encode_utf16());
        let meta = no_reparse_metadata(&mut self.nt_path);
        self.nt_path.truncate(start);
        meta.filter(|m| {
            m.is_file()
                && m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
                && m.len() <= MAX_SINGLE_FILE_BYTES as u64
        })
    }
}

// FILE_OPEN_REPARSE_POINT alone covers only the leaf. OBJ_DONT_REPARSE also
// rejects an ancestor replaced by a junction since the parent was resolved.
fn no_reparse_metadata(path: &mut [u16]) -> Option<fs::Metadata> {
    let len = u16::try_from(std::mem::size_of_val(path)).ok()?;
    let name = UNICODE_STRING {
        Length: len,
        MaximumLength: len,
        Buffer: path.as_mut_ptr(),
    };
    let attrs = OBJECT_ATTRIBUTES {
        Length: std::mem::size_of::<OBJECT_ATTRIBUTES>() as u32,
        ObjectName: &name,
        Attributes: OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE,
        ..Default::default()
    };
    let mut handle = ptr::null_mut();
    let mut status = IO_STATUS_BLOCK::default();
    // SAFETY: The counted UTF-16 buffer, attributes and output slots stay live
    // for this synchronous call. Request attributes only, never file contents.
    let result = unsafe {
        NtOpenFile(
            &mut handle,
            FILE_READ_ATTRIBUTES | SYNCHRONIZE,
            &attrs,
            &mut status,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            FILE_NON_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT,
        )
    };
    if result != STATUS_SUCCESS {
        return None;
    }
    // SAFETY: A successful NtOpenFile transfers one owned handle to this File.
    let file = unsafe { File::from_raw_handle(handle) };
    file.metadata().ok()
}
