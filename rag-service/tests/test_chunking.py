from app.chunking import split_text


def test_short_text_is_one_chunk():
    chunks = split_text("Python developer with five years of backend experience.")
    assert len(chunks) == 1
    assert "Python developer" in chunks[0]


def test_empty_text_returns_no_chunks():
    assert split_text("") == []
    assert split_text("   \n\t  ") == []


def test_long_text_splits_into_overlapping_chunks():
    text = " ".join(f"word{i}" for i in range(3000))
    chunks = split_text(text)
    assert len(chunks) > 1
    assert all(chunk.strip() for chunk in chunks)
    # Token splitter targets 256 tokens; allow slack for the character fallback.
    assert all(len(chunk.split()) <= 320 for chunk in chunks)
    # Adjacent chunks should share some vocabulary because of the 40-token overlap.
    first_words = set(chunks[0].split()[-20:])
    second_words = set(chunks[1].split()[:60])
    assert first_words & second_words
