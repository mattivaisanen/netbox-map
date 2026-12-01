# A line can also be the route of a wireless link. Only the choices of
# object_type change: no tables or columns.

import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('contenttypes', '0002_remove_content_type_name'),
        ('netbox_map', '0002_descriptions'),
    ]

    operations = [
        migrations.AlterField(
            model_name='mapshape',
            name='object_type',
            field=models.ForeignKey(
                blank=True,
                limit_choices_to=(
                    models.Q(app_label='dcim', model__in=('cable', 'cablebundle'))
                    | models.Q(app_label='circuits', model='circuit')
                    | models.Q(app_label='wireless', model='wirelesslink')
                ),
                null=True,
                on_delete=django.db.models.deletion.PROTECT,
                related_name='+',
                to='contenttypes.contenttype',
            ),
        ),
    ]
