//! Integration tests for [`LocalFsBlobStore`].

#![allow(
    clippy::expect_used,
    clippy::panic,
    clippy::unwrap_used,
    clippy::similar_names,
    clippy::missing_panics_doc
)]

use sentori_attachment_store::{BlobError, BlobHash, BlobStore, LocalFsBlobStore};
use tempfile::TempDir;

async fn store() -> (TempDir, LocalFsBlobStore) {
    let dir = TempDir::new().expect("tempdir");
    let store = LocalFsBlobStore::new(dir.path()).await.expect("store");
    (dir, store)
}

#[tokio::test]
async fn put_then_get_round_trip() {
    let (_dir, store) = store().await;
    let hash = store.put(b"hello world").await.expect("put");
    let back = store.get(&hash).await.expect("get");
    assert_eq!(back, b"hello world");
    assert_eq!(hash, BlobHash::of(b"hello world"));
}

#[tokio::test]
async fn get_missing_is_not_found() {
    let (_dir, store) = store().await;
    let phantom = BlobHash::of(b"never written");
    let err = store.get(&phantom).await.unwrap_err();
    assert!(matches!(err, BlobError::NotFound));
}

#[tokio::test]
async fn exists_true_after_put_false_before() {
    let (_dir, store) = store().await;
    let hash = BlobHash::of(b"payload");
    assert!(!store.exists(&hash).await.unwrap());
    store.put(b"payload").await.unwrap();
    assert!(store.exists(&hash).await.unwrap());
}

#[tokio::test]
async fn len_returns_size_or_none() {
    let (_dir, store) = store().await;
    let hash = BlobHash::of(b"abcdef");
    assert_eq!(store.len(&hash).await.unwrap(), None);
    store.put(b"abcdef").await.unwrap();
    assert_eq!(store.len(&hash).await.unwrap(), Some(6));
}

#[tokio::test]
async fn delete_then_gone() {
    let (_dir, store) = store().await;
    let hash = store.put(b"deletable").await.unwrap();
    assert!(store.exists(&hash).await.unwrap());
    store.delete(&hash).await.unwrap();
    assert!(!store.exists(&hash).await.unwrap());
    let err = store.get(&hash).await.unwrap_err();
    assert!(matches!(err, BlobError::NotFound));
}

#[tokio::test]
async fn delete_missing_is_silent() {
    let (_dir, store) = store().await;
    let phantom = BlobHash::of(b"never seen");
    store.delete(&phantom).await.expect("idempotent delete");
}

#[tokio::test]
async fn put_is_idempotent_same_bytes_same_hash() {
    let (_dir, store) = store().await;
    let h1 = store.put(b"twice").await.unwrap();
    let h2 = store.put(b"twice").await.unwrap();
    assert_eq!(h1, h2);
    assert_eq!(store.get(&h1).await.unwrap(), b"twice");
}

#[tokio::test]
async fn repeated_upload_repairs_truncated_and_same_size_corruption() {
    let (dir, store) = store().await;
    let bytes = b"original";
    let hash = store.put(bytes).await.unwrap();
    let hex = hash.to_hex();
    let path = dir
        .path()
        .join(&hex[..2])
        .join(format!("{}.bin", &hex[2..]));
    for damaged in [&b""[..], &b"modified"[..]] {
        tokio::fs::write(&path, damaged).await.unwrap();
        assert!(matches!(
            store.get_verified(&hash).await,
            Err(BlobError::HashMismatch)
        ));
        assert_eq!(store.put(bytes).await.unwrap(), hash);
        assert_eq!(store.get_verified(&hash).await.unwrap(), bytes);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_identical_uploads_all_publish_complete_content() {
    use std::sync::Arc;
    let (_dir, store) = store().await;
    let store = Arc::new(store);
    let bytes = Arc::new(vec![0x5a; 4 * 1024 * 1024]);
    let expected = BlobHash::of(&bytes);
    let barrier = Arc::new(tokio::sync::Barrier::new(16));
    let mut writers = Vec::new();
    for _ in 0..16 {
        let (store, bytes, barrier) =
            (Arc::clone(&store), Arc::clone(&bytes), Arc::clone(&barrier));
        writers.push(tokio::spawn(async move {
            barrier.wait().await;
            let hash = store.put(&bytes).await.unwrap();
            assert_eq!(store.get_verified(&hash).await.unwrap(), *bytes);
            hash
        }));
    }
    for writer in writers {
        assert_eq!(writer.await.unwrap(), expected);
    }
    assert_eq!(store.get_verified(&expected).await.unwrap(), *bytes);
    assert_eq!(store.list().await.unwrap().len(), 1);
}

#[tokio::test]
async fn fanout_path_layout() {
    let (dir, store) = store().await;
    let hash = store.put(b"layout-check").await.unwrap();
    let hex = hash.to_hex();
    let expected = dir
        .path()
        .join(&hex[..2])
        .join(format!("{}.bin", &hex[2..]));
    assert!(
        tokio::fs::try_exists(&expected).await.unwrap(),
        "expected blob at {}",
        expected.display()
    );
}

#[tokio::test]
async fn get_verified_passes_for_intact_blob() {
    let (_dir, store) = store().await;
    let hash = store.put(b"intact").await.unwrap();
    let bytes = store.get_verified(&hash).await.unwrap();
    assert_eq!(bytes, b"intact");
}

#[tokio::test]
async fn get_verified_catches_corruption() {
    let (dir, store) = store().await;
    let hash = store.put(b"original").await.unwrap();
    // Overwrite the on-disk bytes with different content (same
    // path — simulating disk corruption / tampering).
    let hex = hash.to_hex();
    let path = dir
        .path()
        .join(&hex[..2])
        .join(format!("{}.bin", &hex[2..]));
    tokio::fs::write(&path, b"corrupted").await.unwrap();
    let err = store.get_verified(&hash).await.unwrap_err();
    assert!(matches!(err, BlobError::HashMismatch));
    // The unverified get still returns the corrupted bytes.
    assert_eq!(store.get(&hash).await.unwrap(), b"corrupted");
}

#[tokio::test]
async fn empty_payload_round_trips() {
    let (_dir, store) = store().await;
    let hash = store.put(&[]).await.unwrap();
    assert_eq!(hash, BlobHash::of(&[]));
    assert_eq!(store.get(&hash).await.unwrap(), b"");
}

#[tokio::test]
async fn new_unchecked_works_when_dir_exists() {
    let dir = TempDir::new().unwrap();
    let store = LocalFsBlobStore::new_unchecked(dir.path());
    let hash = store.put(b"unchecked").await.unwrap();
    assert_eq!(store.get(&hash).await.unwrap(), b"unchecked");
}

#[tokio::test]
async fn root_accessor_returns_configured_path() {
    let dir = TempDir::new().unwrap();
    let store = LocalFsBlobStore::new(dir.path()).await.unwrap();
    assert_eq!(store.root(), dir.path());
}

#[tokio::test]
async fn list_enumerates_blobs_with_mtimes() {
    let (_dir, store) = store().await;
    let h1 = store.put(b"blob one").await.expect("put 1");
    let h2 = store.put(b"blob two").await.expect("put 2");

    let listed = store.list().await.expect("list");
    let hashes: Vec<_> = listed.iter().map(|(h, _)| *h).collect();
    assert_eq!(listed.len(), 2);
    assert!(hashes.contains(&h1));
    assert!(hashes.contains(&h2));
    for (_, mtime) in &listed {
        assert!(*mtime > std::time::SystemTime::UNIX_EPOCH);
    }
}

#[tokio::test]
async fn list_skips_tmp_and_foreign_files() {
    let (dir, store) = store().await;
    let h = store.put(b"real blob").await.expect("put");
    // A crashed write's leftover and a stray file must not surface.
    std::fs::create_dir_all(dir.path().join("ab")).expect("mkdir");
    std::fs::write(dir.path().join("ab/deadbeef.bin.tmp"), b"partial").expect("tmp");
    std::fs::write(dir.path().join("not-a-fanout-dir"), b"stray").expect("stray");

    let listed = store.list().await.expect("list");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].0, h);
}
