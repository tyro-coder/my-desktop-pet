import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { api, speciesLabel, type Pet, type Species, type SpeciesOption } from '../../lib/api';
import { Modal } from '../Modal';
import { ArrowUpRight, Plus, Trash } from '../Icons';

interface PetModalProps {
  open: boolean;
  mode: 'add' | 'edit';
  pet: Pet | null;
  speciesOptions: SpeciesOption[];
  onClose: () => void;
  onSaved: (pet: Pet, meta: { created: boolean; replacedImage: boolean }) => void;
  /** 仅部分字段保存成功（如名字已保存、照片上传失败）时同步列表，不关闭弹窗 */
  onPartialUpdate: (pet: Pet) => void;
  onDelete: (pet: Pet) => Promise<void>;
}

const MAX_BYTES = 8 * 1024 * 1024;
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export function PetModal({
  open,
  mode,
  pet,
  speciesOptions,
  onClose,
  onSaved,
  onPartialUpdate,
  onDelete,
}: PetModalProps) {
  const [name, setName] = useState('');
  const [species, setSpecies] = useState<Species>('cat');
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [sampleLoading, setSampleLoading] = useState<Species | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const availableSpecies = useMemo<SpeciesOption[]>(() => {
    const base =
      speciesOptions.length > 0
        ? speciesOptions
        : [
            { key: 'cat', label: '猫' },
            { key: 'dog', label: '狗' },
          ];
    if (pet && !base.some((item) => item.key === pet.species)) {
      return [{ key: pet.species, label: pet.speciesLabel || speciesLabel(pet.species) }, ...base];
    }
    return base;
  }, [pet, speciesOptions]);

  // 打开弹窗时初始化表单
  useEffect(() => {
    if (!open) return;
    setName(pet?.name ?? '');
    setSpecies(
      pet?.species ??
        (availableSpecies.some((item) => item.key === species)
          ? species
          : (availableSpecies[0]?.key ?? 'cat')),
    );
    setFile(null);
    setDragOver(false);
    setSampleLoading(null);
    setBusy(false);
    setError(null);
    setNameError(null);
    setPhotoError(null);
    setConfirmDelete(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, pet]);

  const handleDelete = async () => {
    if (!pet || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onDelete(pet);
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : '删除失败，请稍后再试');
      setConfirmDelete(false);
    } finally {
      setBusy(false);
    }
  };

  // 预览地址：新选择的文件用 ObjectURL，否则沿用已有参考图
  useEffect(() => {
    if (!file) {
      setPreviewUrl(pet?.refImageUrl ?? null);
      return undefined;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file, pet?.refImageUrl]);

  const acceptFile = (candidate: File | null | undefined) => {
    if (!candidate) return;
    if (!ALLOWED_TYPES.includes(candidate.type)) {
      setPhotoError('仅支持 JPG、PNG 或 WebP 格式的宠物照片');
      return;
    }
    if (candidate.size > MAX_BYTES) {
      setPhotoError('照片不能超过 8MB，请压缩后再试');
      return;
    }
    setPhotoError(null);
    setError(null);
    setFile(candidate);
  };

  const useSample = async (sample: 'cat' | 'dog') => {
    if (busy || sampleLoading) return;
    setSampleLoading(sample);
    setPhotoError(null);
    try {
      const res = await fetch(`/demo/${sample}-source.jpg`);
      if (!res.ok) throw new Error('示例照片加载失败');
      const blob = await res.blob();
      const sampleFile = new File([blob], `${sample}-source.jpg`, { type: 'image/jpeg' });
      if (availableSpecies.some((item) => item.key === sample)) setSpecies(sample);
      setFile(sampleFile);
      setError(null);
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : '示例照片加载失败，请稍后再试');
    } finally {
      setSampleLoading(null);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    acceptFile(event.dataTransfer.files?.[0]);
  };

  const openPicker = () => {
    if (!busy) inputRef.current?.click();
  };

  const handleZoneKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openPicker();
    }
  };

  const handleSubmit = async () => {
    if (busy) return;
    const trimmed = name.trim();
    let invalid = false;
    if (!trimmed) {
      setNameError('请给宠物起个名字');
      invalid = true;
    } else if (trimmed.length > 16) {
      setNameError('宠物名字最多 16 个字');
      invalid = true;
    }
    if (mode === 'add' && !file) {
      setPhotoError('请上传一张宠物参考照片，或点「用示例照片」');
      invalid = true;
    }
    if (invalid) return;

    setBusy(true);
    setError(null);
    try {
      if (mode === 'add' && file) {
        const form = new FormData();
        form.append('name', trimmed);
        form.append('species', species);
        form.append('image', file);
        const res = await api<{ pet: Pet }>('/api/pets', { method: 'POST', formData: form });
        onSaved(res.pet, { created: true, replacedImage: true });
        return;
      }
      if (mode === 'edit' && pet) {
        let updated = pet;
        if (trimmed !== pet.name) {
          const res = await api<{ pet: Pet }>(`/api/pets/${pet.id}`, {
            method: 'PATCH',
            body: { name: trimmed },
          });
          updated = res.pet;
        }
        if (file) {
          try {
            const form = new FormData();
            form.append('image', file);
            const res = await api<{ pet: Pet }>(`/api/pets/${pet.id}/image`, {
              method: 'POST',
              formData: form,
            });
            updated = res.pet;
          } catch (uploadError) {
            if (updated !== pet) onPartialUpdate(updated);
            setError(
              `名字已保存，但新照片没有上传成功：${uploadError instanceof Error ? uploadError.message : '请稍后再试'}`,
            );
            return;
          }
        }
        onSaved(updated, { created: false, replacedImage: Boolean(file) });
      }
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : '保存失败，请稍后再试');
    } finally {
      setBusy(false);
    }
  };

  const isEdit = mode === 'edit';
  const hasImage = Boolean(previewUrl);

  return (
    <Modal
      open={open}
      onClose={onClose}
      locked={busy}
      size="md"
      eyebrow={isEdit ? 'EDIT PET · 编辑宠物' : 'NEW PET · 添加宠物'}
      title={isEdit ? `编辑「${pet?.name ?? ''}」` : '添加一只毛孩子'}
      footer={
        <>
          {isEdit && pet && (
            <button
              type="button"
              className={`pet-delete ${confirmDelete ? 'is-danger' : ''}`}
              onClick={() => {
                if (!confirmDelete) {
                  setConfirmDelete(true);
                  return;
                }
                void handleDelete();
              }}
              onBlur={() => setConfirmDelete(false)}
              disabled={busy}
            >
              <Trash width={15} height={15} />
              <span>{confirmDelete ? '再点一次确认删除' : '删除宠物'}</span>
            </button>
          )}
          <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="button" className="btn btn--peach btn--sm modal-submit" onClick={() => void handleSubmit()} disabled={busy}>
            <span>{busy ? '正在保存…' : isEdit ? '保存修改' : '添加宠物'}</span>
            <span className="btn__icon">
              {busy ? <span className="mini-spinner" aria-hidden="true" /> : isEdit ? <ArrowUpRight width={16} height={16} /> : <Plus width={16} height={16} />}
            </span>
          </button>
        </>
      }
    >
      <div className="pet-form">
        {error && (
          <div className="studio-alert" role="alert">
            {error}
          </div>
        )}

        <div className="pet-form__row">
          <label className={`field ${nameError ? 'has-error' : ''}`}>
            <span className="field__label mono">NAME / 名字</span>
            <input
              type="text"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                if (nameError) setNameError(null);
              }}
              placeholder="比如：小橘、年糕、旺财"
              maxLength={16}
              autoFocus
              onKeyDown={(event) => {
                if (event.key === 'Enter') void handleSubmit();
              }}
            />
            {nameError && <span className="field__err">{nameError}</span>}
          </label>

          <div className="field">
            <span className="field__label mono">SPECIES / 宠物物种</span>
            <div className="species-pick species-pick--text" role="radiogroup" aria-label="选择宠物物种">
              {availableSpecies.map((item) => {
                const active = species === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`species-pick__btn species-pick__btn--text ${active ? 'is-active' : ''}`}
                    onClick={() => setSpecies(item.key)}
                    disabled={busy}
                  >
                    <span className="serif">{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="field">
          <span className="field__label mono">REFERENCE PHOTO / 参考照片（仅 1 张）</span>
          <div
            className={`pet-photo ${dragOver ? 'is-drag' : ''} ${photoError ? 'has-error' : ''}`}
            onDragOver={(event) => {
              event.preventDefault();
              if (!busy) setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={busy ? (event) => event.preventDefault() : handleDrop}
          >
            <div
              className="pet-photo__preview"
              role="button"
              tabIndex={0}
              aria-label={hasImage ? '更换参考照片' : '选择参考照片'}
              onClick={openPicker}
              onKeyDown={handleZoneKey}
            >
              {previewUrl ? (
                <>
                  <img src={previewUrl} alt="宠物参考照片预览" />
                  <span className="pet-photo__change mono">点击更换</span>
                </>
              ) : (
                <span className="pet-photo__empty">
                  <Plus width={22} height={22} />
                  <em>点击或拖拽照片</em>
                </span>
              )}
            </div>

            <div className="pet-photo__side">
              <div className="pet-photo__actions">
                <button type="button" className="chip-btn chip-btn--solid" onClick={openPicker} disabled={busy}>
                  {hasImage ? '更换照片' : '选择照片'}
                </button>
                <button
                  type="button"
                  className="chip-btn"
                  onClick={() => void useSample('cat')}
                  disabled={busy || sampleLoading !== null}
                >
                  {sampleLoading === 'cat' ? '载入中…' : '用示例猫照'}
                </button>
                <button
                  type="button"
                  className="chip-btn"
                  onClick={() => void useSample('dog')}
                  disabled={busy || sampleLoading !== null}
                >
                  {sampleLoading === 'dog' ? '载入中…' : '用示例狗照'}
                </button>
              </div>
              <p className="pet-photo__hint">
                支持 JPG / PNG / WebP，不超过 8MB。会自动转正并裁成 900×900 方形。
              </p>
              <p className="pet-photo__hint">
                {isEdit
                  ? '每只宠物只保留 1 张参考图，上传新照片会替换旧照片。'
                  : '每只宠物只保留 1 张参考图，添加后也可以随时替换。'}
              </p>
              {photoError && <p className="field__err">{photoError}</p>}
            </div>

            <input
              ref={inputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              hidden
              onChange={(event) => {
                acceptFile(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
          </div>
        </div>
      </div>
    </Modal>
  );
}
